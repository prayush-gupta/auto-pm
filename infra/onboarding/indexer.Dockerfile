FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
WORKDIR /opt/auto-pm
COPY infra/onboarding/indexer-requirements.txt /opt/auto-pm/
RUN pip install --no-cache-dir -r indexer-requirements.txt \
 && useradd -u 1000 -m indexer \
 && install -d -o 1000 -g 1000 /projects
COPY tools/rag_index.py tools/folder_rag.py /opt/auto-pm/tools/
COPY vendor/auto-rag/ /opt/auto-rag/
COPY infra/onboarding/indexer.py /opt/auto-pm/tools/
RUN cd /opt/auto-rag && sha256sum -c SHA256SUMS
ENV PYTHONDONTWRITEBYTECODE=1 AUTO_RAG_ROOT=/opt/auto-rag LOCALRAG_SETTINGS=/tmp/autopm-localrag.json
USER 1000:1000
CMD ["python","/opt/auto-pm/tools/indexer.py"]
