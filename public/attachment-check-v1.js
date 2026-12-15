export async function fingerprint(file) {
  if (!file || file.size < 5 || file.size > 25_000_000) {
    throw new Error('Select a nonempty PDF up to 25 MB.');
  }
  const bytes = await file.arrayBuffer();
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') {
    throw new Error('The selected file lacks a PDF header. Choose a PDF export.');
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error('Open this page over HTTPS in a browser that supports Web Crypto.');
  }
  const sha = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(sha), x => x.toString(16).padStart(2, '0')).join('');
}

function mount(form) {
  const result = form.querySelector('output');
  const submit = form.querySelector('[type=submit]');
  let revision = 0;
  function show(text, state) {
    result.textContent = text;
    result.dataset.state = state;
  }
  function clear() {
    revision++;
    submit.disabled = false;
    show('', '');
  }
  form.addEventListener('reset', clear);
  form.addEventListener('input', clear);
  window.addEventListener('pagehide', () => form.reset());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const id = ++revision;
    submit.disabled = true;
    show('Comparing both files…', '');
    try {
      const [original, candidate] = await Promise.all(
        Array.from(form.querySelectorAll('input'), el => fingerprint(el.files[0]))
      );
      if (id !== revision) return;
      if (original === candidate) {
        show('Exact match. Both copies have the same SHA-256 fingerprint.\n' + original, 'match');
      } else {
        show('Different files. Stop and check the version before attaching.\nApproved copy · ' +
          original + '\nSelected copy · ' + candidate, 'issue');
      }
    } catch (error) {
      if (id === revision) show(error.message || 'Unable to read these files. Choose both PDFs again.', 'issue');
    } finally {
      if (id === revision) submit.disabled = false;
    }
  });
}
if (typeof document !== 'undefined') mount(document.getElementById('comparison'));
