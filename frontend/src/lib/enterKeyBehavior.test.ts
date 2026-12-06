import { describe, expect, it, vi } from "vitest";
import { handleEnterKeyDown } from "./enterKeyBehavior";

const dispatchEnter = (field: HTMLElement, shiftKey = false) => {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    shiftKey,
  });
  field.dispatchEvent(event);
  handleEnterKeyDown(event);
  return event;
};

describe("Enter key behavior", () => {
  it("submits a field's form on Enter", () => {
    const form = document.createElement("form");
    const input = document.createElement("input");
    const requestSubmit = vi.fn();
    form.requestSubmit = requestSubmit;
    form.append(input);
    document.body.append(form);

    const event = dispatchEnter(input);

    expect(event.defaultPrevented).toBe(true);
    expect(requestSubmit).toHaveBeenCalledOnce();
    form.remove();
  });

  it("preserves Shift+Enter line breaks in multiline fields", () => {
    const form = document.createElement("form");
    const textarea = document.createElement("textarea");
    const requestSubmit = vi.fn();
    form.requestSubmit = requestSubmit;
    form.append(textarea);
    document.body.append(form);

    const event = dispatchEnter(textarea, true);

    expect(event.defaultPrevented).toBe(false);
    expect(requestSubmit).not.toHaveBeenCalled();
    form.remove();
  });

  it("moves to the next text field when no form is present", () => {
    const main = document.createElement("main");
    const first = document.createElement("input");
    const next = document.createElement("input");
    main.append(first, next);
    document.body.append(main);

    const event = dispatchEnter(first);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(next);
    main.remove();
  });

  it("uses the marked action in a field's scope", () => {
    const scope = document.createElement("div");
    const input = document.createElement("textarea");
    const submit = document.createElement("button");
    scope.dataset.enterScope = "";
    submit.dataset.enterSubmit = "";
    const click = vi.spyOn(submit, "click");
    scope.append(input, submit);
    document.body.append(scope);

    dispatchEnter(input);

    expect(click).toHaveBeenCalledOnce();
    scope.remove();
  });

  it("does not override a field's existing Enter handler", () => {
    const form = document.createElement("form");
    const input = document.createElement("input");
    const requestSubmit = vi.fn();
    form.requestSubmit = requestSubmit;
    form.append(input);
    document.body.append(form);
    input.addEventListener("keydown", (event) => event.preventDefault());

    dispatchEnter(input);

    expect(requestSubmit).not.toHaveBeenCalled();
    form.remove();
  });
});
