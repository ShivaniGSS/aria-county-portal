/** QA mode: our own view of the pipeline's notes, rules and review queues. Never on for a county user.
 * Turned on locally with ?qa=1 (remembered in this browser); ?qa=0 turns it off. */
export function isQA(): boolean {
  try {
    const q = new URLSearchParams(location.hash.split('?')[1] ?? location.search).get('qa')
    if (q === '1') localStorage.setItem('aria.qa', '1')
    if (q === '0') localStorage.removeItem('aria.qa')
    return localStorage.getItem('aria.qa') === '1'
  } catch { return false }
}
