(function (root) {
  function render(container, evidence, references, artifactUrl) {
    container.replaceChildren();
    const text = value => { const p = document.createElement('p'); p.textContent = value; container.append(p); };
    text('Foundation, execution approval and repository authority remain separate prerequisites. Screenshots do not establish design compliance.');
    if (!evidence) { text('Visual evidence has not run.'); return; }
    text(`${evidence.status || 'unknown'} — ${evidence.bundleHash} — ${evidence.implementationRevision} — ${evidence.elapsedMs ?? 'unknown'} ms`);
    if (evidence.error) text(evidence.error);
    const original = references || [], captures = evidence.screenshots || [];
    for (const shot of captures) {
      const finding = shot.comparison;
      if (!finding) continue;
      text([shot.state, finding.severity, finding.reason].join(' · '));
      if (!finding.regions?.length) continue;
      const image = new Image();
      const canvas = document.createElement('canvas');
      canvas.style.maxWidth = '100%';
      canvas.setAttribute('aria-label','Implementation with changed areas highlighted');
      image.onload = () => {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image,0,0);
        ctx.strokeStyle = '#db165a';
        for (const {x,y} of finding.regions) ctx.strokeRect(x,y,24,24);
      };
      image.src = artifactUrl(shot.path);
      container.append(canvas);
    }
    if (original.length && captures.length) {
      const field = (label, items) => {
        const wrapper = document.createElement('label');
        wrapper.textContent = label;
        const select = document.createElement('select');
        items.forEach(item => select.add(new Option(item.state || item.path.replace(/^reference:/, ''))));
        wrapper.append(select);
        container.append(wrapper);
        return select;
      };
      const design = field('Approved screen', original);
      const capture = field('Implementation screenshot', captures);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Compare selected images';
      const report = document.createElement('p');
      report.setAttribute('role', 'status');
      container.append(button, report);
      design.onchange = capture.onchange = () => { report.textContent = ''; };
      button.onclick = async () => {
        button.disabled = design.disabled = capture.disabled = true;
        try {
          const [a, b] = await Promise.all([original[design.selectedIndex], captures[capture.selectedIndex]].map(async item => {
            const image = new Image();
            const url = artifactUrl(item.path);
            if (!url) throw Error();
            image.src = url;
            await image.decode();
            return image;
          }));
          if (a.naturalWidth !== b.naturalWidth || a.naturalHeight !== b.naturalHeight) {
            report.textContent = `Size mismatch. Approved ${a.naturalWidth} × ${a.naturalHeight}, implemented ${b.naturalWidth} × ${b.naturalHeight}. Capture the same viewport to compare pixels.`;
            return;
          }
          const width = a.naturalWidth, height = a.naturalHeight;
          if (!width || !height || width * height > 16000000) {
            report.textContent = 'Choose a smaller capture for pixel comparison.';
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d', {willReadFrequently:true});
          function pixels(image) {
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(image, 0, 0);
            return ctx.getImageData(0, 0, width, height).data;
          }
          const expected = pixels(a), actual = pixels(b);
          let changed = 0, left = width, top = height, right = 0, bottom = 0;
          for (let i = 0; i < expected.length; i += 4) {
            if (expected[i] === actual[i] && expected[i+1] === actual[i+1] &&
                expected[i+2] === actual[i+2] && expected[i+3] === actual[i+3]) continue;
            const x = (i / 4) % width, y = Math.floor(i / 4 / width);
            changed++;
            left = Math.min(left, x); top = Math.min(top, y);
            right = Math.max(right, x); bottom = Math.max(bottom, y);
          }
          report.textContent = changed ?
            `${changed} pixels differ (${(100 * changed / width / height).toFixed(2)}%). Differences span (${left}, ${top}) to (${right}, ${bottom}). Review content and font rendering before classifying a defect.` :
            'These captures have identical pixels.';
        } catch {
          report.textContent = 'Unable to read both retained images. Check access and reload the evidence.';
        } finally {
          button.disabled = design.disabled = capture.disabled = false;
        }
      };
    }
    for (const [label, images] of [['Approved reference', references || []], ['Implementation', evidence.screenshots || []]]) {
      for (const item of images) {
        const url = artifactUrl(item.path); // Coordinator resolves retained, project-scoped artifacts.
        if (!url) { text(`${label}: artifact unavailable`); continue; }
        const img = document.createElement('img'); img.src = url; img.alt = `${label}: ${item.state || item.path}`;
        img.style.maxWidth = '45%'; container.append(img);
      }
    }
    text(JSON.stringify({ interactions: evidence.interactions, accessibility: evidence.accessibility, usage: evidence.usage || { cost: { status: 'unknown' } } }));
  }
  root.UxDeliveryEvidence = { render };
})(globalThis);
