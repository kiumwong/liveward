// Minimal DOM interaction fixture. NOT browser/AX acceptance.
export function restoreDom() {
  const doc = {
    activeElement: null,
    createElement(tag) {
      return {
        tag,
        hidden: false,
        disabled: false,
        children: [],
        attrs: {},
        listeners: {},
        textContent: "",
        setAttribute(key, value) {
          this.attrs[key] = value;
        },
        appendChild(child) {
          this.children.push(child);
        },
        append(...children) {
          this.children.push(...children);
        },
        replaceChildren(...children) {
          this.children = children;
        },
        addEventListener(event, listener) {
          this.listeners[event] = listener;
        },
        click() {
          if (!this.disabled && !this.hidden) {
            if (this.onclick) this.onclick();
            else this.listeners.click?.();
          }
        },
        focus() {
          doc.activeElement = this;
        },
        remove() {
          this.removed = true;
        },
      };
    },
  };
  return doc;
}
