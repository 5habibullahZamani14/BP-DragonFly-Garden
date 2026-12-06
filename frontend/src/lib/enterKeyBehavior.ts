const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const isVisible = (element: HTMLElement) => {
  let current: HTMLElement | null = element;
  while (current) {
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") return false;
    current = current.parentElement;
  }
  return true;
};

export const handleEnterKeyDown = (event: KeyboardEvent) => {
  if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || event.repeat) return;
  if (!(event.target instanceof HTMLElement)) return;

  const field = event.target.closest<HTMLElement>(
    'input, textarea, [contenteditable="true"]',
  );
  if (!field) return;
  if (
    field instanceof HTMLInputElement &&
    (NON_TEXT_INPUT_TYPES.has(field.type) || field.disabled || field.readOnly)
  ) {
    return;
  }
  if (
    field instanceof HTMLTextAreaElement &&
    (field.disabled || field.readOnly)
  ) {
    return;
  }

  const supportsLineBreaks =
    field instanceof HTMLTextAreaElement || field.isContentEditable;
  if (event.shiftKey && supportsLineBreaks) return;

  const form =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field.form
      : field.closest("form");
  if (form) {
    event.preventDefault();
    form.requestSubmit();
    return;
  }

  const enterScope = field.closest<HTMLElement>("[data-enter-scope]");
  const submitButton =
    enterScope?.querySelector<HTMLButtonElement>("[data-enter-submit]:not(:disabled)");
  if (submitButton) {
    event.preventDefault();
    submitButton.click();
    return;
  }

  event.preventDefault();
  const scope =
    field.closest<HTMLElement>('[role="dialog"]') ??
    field.closest<HTMLElement>("main") ??
    document.body;
  const fields = Array.from(
    scope.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]):not([disabled]):not([readonly]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]):not([type="color"]), textarea:not([disabled]):not([readonly]), [contenteditable="true"]:not([aria-disabled="true"])',
    ),
  ).filter(isVisible);
  const fieldIndex = fields.indexOf(field);
  fields[fieldIndex + 1]?.focus();
};
