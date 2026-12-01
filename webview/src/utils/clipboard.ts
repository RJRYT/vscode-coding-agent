/**
 * Clipboard helper for VS Code webviews.
 *
 * navigator.clipboard can be unavailable when a webview does not have clipboard
 * permissions or is running in a restricted context. Fall back to the legacy
 * copy command using a temporary, selectable textarea.
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (typeof text !== 'string') return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Continue with the VS Code webview-compatible fallback.
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.left = '-10000px';
  textarea.style.top = '0';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  const activeElement = document.activeElement as HTMLElement | null;
  document.body.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (activeElement?.isConnected) activeElement.focus();
  }
}
