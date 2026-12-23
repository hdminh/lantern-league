/**
 * Copy text from a field on the page. navigator.clipboard only exists on https and localhost,
 * so a plain LAN address needs the older selection route.
 * On failure the text stays selected, ready for the keyboard shortcut.
 */
export async function copyFrom(field: HTMLInputElement): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(field.value);
      return true;
    }
  } catch {
    // Permission refused: try the selection route.
  }
  field.focus({ preventScroll: true });
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}
