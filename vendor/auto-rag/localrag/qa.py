"""Ask questions of a localrag store: retrieval + a local Ollama chat model.

Quick use (one-off call; opens and closes the store each time)::

    from localrag import ask
    result = ask("C:/docs", "What is the refund policy?", llm="gemma4:latest")
    print(result["answer"])
    for s in result["sources"]:
        print(s["file"], s["score"])

For repeated calls, keep one ``KnowledgeBase`` open. The store's vectors are
loaded once, so every later question is much faster::

    from localrag import KnowledgeBase
    with KnowledgeBase("C:/docs", llm="gemma4:latest") as kb:
        hits = kb.search("refund policy", k=3)          # retrieval only, no LLM
        result = kb.ask("How long do refunds take?")    # answer + sources
        followup = kb.ask("And for SOPs?", history=result["history"])
"""
import json
import urllib.request

from . import settings
from .ollama_client import generate, keep_alive_value, list_models
from .reader import open_store

SYSTEM_PROMPT = (
    "You answer questions using ONLY the numbered context excerpts provided with "
    "each question. Cite the excerpts you use like [1] or [2][3]. If the excerpts "
    "do not contain the answer, say you could not find it in the documents. "
    "Do not use outside knowledge and do not invent details. When a memory is marked "
    "contested, disclose the disagreement and cite the relevant claims; do not choose "
    "a winner unless the supplied source context clearly resolves it. A user-corrected "
    "memory is a manual assertion and must not be attributed to its older source excerpt. "
    "A source-reliability value is user-assessed metadata; do not treat it as a claim from the source."
)

REWRITE_PROMPT = (
    "Given the conversation and a follow-up question, rewrite the follow-up as one "
    "standalone search query that makes sense without the conversation. "
    "Output only the query.\n\nConversation:\n{history}\n\nFollow-up: {question}"
)

NOT_FOUND = "I could not find anything relevant in the documents."


def rewrite_query(llm, history, question, num_ctx=None):
    """Turn 'and what about the SOPs?' into a self-contained query for retrieval."""
    if not history:
        return question
    recent = "\n".join(f"{m['role']}: {m['content'][:300]}" for m in history[-4:])
    try:
        rewritten = generate(llm, REWRITE_PROMPT.format(history=recent, question=question),
                             keep_alive=True, num_ctx=num_ctx)
    except Exception:
        return question
    rewritten = rewritten.strip().splitlines()[-1].strip() if rewritten.strip() else ""
    return rewritten or question


CHARS_PER_TOKEN = 2.5     # conservative, so the prompt stays inside the context window
CONTEXT_SHARE = 0.6       # share of num_ctx (in characters) the excerpts may fill; the rest is for rules, history and the answer
MIN_CHUNK_CHARS_SHOWN = 1500
MAX_CHUNK_CHARS_SHOWN = 8000


def chunk_char_budget(n_hits, num_ctx=None):
    """Characters of each retrieved chunk to show the model.

    Chunks can be much longer than the old fixed 1500-character cut (chunk sizes go
    up to 20000), which silently dropped the end of long chunks. The budget now
    follows the context window and the number of excerpts.
    """
    num_ctx = num_ctx or 8192
    share = int(num_ctx * CHARS_PER_TOKEN * CONTEXT_SHARE) // max(1, n_hits)
    return max(MIN_CHUNK_CHARS_SHOWN, min(MAX_CHUNK_CHARS_SHOWN, share))


def build_context(hits, max_chars=1500, chunk_chars=None):
    """Render chunks and structured memories with their provenance for citations.

    `max_chars` limits memory claims and excerpts; `chunk_chars` (default: `max_chars`)
    limits document chunks.
    """
    chunk_chars = chunk_chars or max_chars
    parts = []
    for i, hit in enumerate(hits, 1):
        if hit.get("kind") == "memory":
            user_edited = hit.get("extractor_model") == "user-edited"
            source_label = "user-maintained local memory" if user_edited else hit.get("file")
            detail = (f"memory: {hit.get('category', 'fact')}; status: {hit.get('status', 'active')}; "
                      f"confidence: {hit.get('confidence', 0):.2f}; source: {source_label}")
            if not user_edited:
                detail += f" (characters {hit.get('start')}-{hit.get('end')})"
            if hit.get("related_via"):
                detail += f"; graph-related via: {hit['related_via']}"
            if hit.get("sources") and user_edited:
                detail += "; previous source references are historical, not direct evidence for this correction"
            elif hit.get("sources"):
                refs = [f"{s['document_path']} (characters {s['char_start']}-{s['char_end']})"
                        for s in hit["sources"] if s.get("is_current")]
                if refs:
                    detail += "; provenance: " + "; ".join(refs)
                ratings = [f"{s['document_path']}={float(s['source_reliability']):.2f}"
                           for s in hit["sources"] if s.get("is_current")
                           and s.get("source_reliability") is not None]
                if ratings:
                    detail += "; user-rated source reliability: " + ", ".join(ratings)
            body = f"Memory claim: {hit['text'][:max_chars]}"
            if hit.get("source_excerpt") and not user_edited:
                body += f"\nSupporting source excerpt: {hit['source_excerpt'][:max_chars]}"
            parts.append(f"[{i}] ({detail})\n{body}")
        else:
            parts.append(f"[{i}] (source: {hit['file']})\n{hit['text'][:chunk_chars]}")
    return "\n\n".join(parts)


def iter_chat(llm, messages, num_ctx=8192):
    """Yield answer text pieces from Ollama's /api/chat as they stream in."""
    payload = {"model": llm, "messages": messages, "stream": True,
               "keep_alive": keep_alive_value(),
               "options": {"temperature": 0.2, "num_ctx": num_ctx}}
    req = urllib.request.Request(settings.get("ollama_url") + "/api/chat", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=settings.get("ollama_timeout")) as resp:
        for line in resp:
            if not line.strip():
                continue
            chunk = json.loads(line)
            if chunk.get("error"):
                raise RuntimeError(chunk["error"])
            piece = chunk.get("message", {}).get("content", "")
            if piece:
                yield piece


def build_messages(hits, history, question, num_ctx=None):
    """The chat model's prompt: system rules, recent history, then context and question."""
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    keep = settings.get("chat_history_messages")
    if keep:
        messages += history[-keep:]  # recent turns for conversational continuity
    messages.append({"role": "user",
                     "content": f"Context:\n{build_context(hits, chunk_chars=chunk_char_budget(len(hits), num_ctx))}"
                                f"\n\nQuestion: {question}"})
    return messages


def retrieve(store, llm, history, question, k=5, num_ctx=None):
    """Rewrite the question for search; return (hits, messages for the chat model)."""
    hits = store.search(rewrite_query(llm, history, question, num_ctx), k)
    return hits, build_messages(hits, history, question, num_ctx)


def _default_llm():
    _embed, chat_models = list_models()
    if not chat_models:
        raise RuntimeError("No chat model installed in Ollama. Run: ollama pull gemma4")
    return chat_models[0]


class KnowledgeBase:
    """A built store plus a chat model, ready to search and answer.

    Not thread-safe: SQLite connections belong to the thread that opened them,
    so create one KnowledgeBase per thread (or per request in a web server).
    """

    def __init__(self, folder, llm=None, k=5, num_ctx=8192):
        self.store = open_store(folder)
        self.llm = llm or _default_llm()
        self.k = k
        self.num_ctx = num_ctx

    # -- lifecycle -----------------------------------------------------------
    def close(self):
        self.store.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    # -- retrieval only (no LLM call, fastest) -------------------------------
    def search(self, query, k=None, mode=None, include_memories=True):
        """Search document chunks and structured memories in one ranked result."""
        return self.store.search(query, k or self.k, mode=mode,
                                 include_memories=include_memories)

    def search_memories(self, query, k=10, category=None, entity=None):
        """Search structured memories, optionally filtering by category or entity."""
        return self.store.search_memories(query, k=k, category=category, entity=entity)

    def related_memories(self, entity_name, k=20):
        """Retrieve claims linked to a known entity in the local knowledge graph."""
        return self.store.related_memories(entity_name, k=k)

    # -- retrieval + answer ----------------------------------------------------
    def ask(self, question, history=None, k=None):
        """Answer a question from the documents.

        Returns {"answer": str, "sources": [{file, score, text}], "history": [...]}.
        Pass the returned "history" back in to continue the conversation.
        """
        hits, tokens = self.ask_stream(question, history, k)
        answer = "".join(tokens) if hits else NOT_FOUND
        return {"answer": answer,
                "sources": hits,
                "history": (history or []) + [{"role": "user", "content": question},
                                              {"role": "assistant", "content": answer}]}

    def ask_stream(self, question, history=None, k=None):
        """Like ask(), but returns (sources, token_iterator) so you can print as it streams."""
        history = list(history or [])
        hits, messages = retrieve(self.store, self.llm, history, question, k or self.k,
                                  num_ctx=self.num_ctx)
        if not hits:
            return [], iter(())
        return hits, iter_chat(self.llm, messages, self.num_ctx)


def ask(folder, question, llm=None, history=None, k=5, num_ctx=8192):
    """One-off helper: open the store, answer one question, close it.

    Convenient, but reloads the store on every call. In loops or servers use
    KnowledgeBase instead.
    """
    with KnowledgeBase(folder, llm=llm, k=k, num_ctx=num_ctx) as kb:
        return kb.ask(question, history=history)


def search(folder, query, k=5, mode=None, include_memories=True):
    """One-off retrieval-only helper (no chat model needed for BM25-only stores)."""
    with open_store(folder) as store:
        return store.search(query, k, mode=mode, include_memories=include_memories)
