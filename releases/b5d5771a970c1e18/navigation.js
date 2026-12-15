const compactNavigation = "(max-width:850px)";
const arrowSteps = {ArrowUp:-1, ArrowLeft:-1, ArrowDown:1, ArrowRight:1};

export function tabReordering(nav, getOrder, saveOrder) {
  const links = new Map([...nav.querySelectorAll("a[data-nav]")].map((link) => [link.dataset.nav, link]));
  const compact = matchMedia(compactNavigation);
  let pointer;
  let suppressClick = false;

  function applyOrder() {
    const focused = document.activeElement;
    let position = nav.firstElementChild;
    for (const key of getOrder()) {
      const link = links.get(key);
      if (!link) continue;
      if (link !== position) nav.insertBefore(link, position);
      position = link.nextElementSibling;
    }
    if (nav.contains(focused) && document.activeElement !== focused) focused.focus({preventScroll:true});
  }

  async function move(key, target, after) {
    if (key === target) return;
    const order = [...getOrder()];
    const from = order.indexOf(key);
    if (from < 0 || !order.includes(target)) return;
    order.splice(from, 1);
    const to = order.indexOf(target) + Number(after);
    if (from === to) return;
    order.splice(to, 0, key);
    await saveOrder(order, key);
    applyOrder();
  }

  function step(key, direction) {
    const order = getOrder();
    const target = order[order.indexOf(key) + direction];
    if (target) return move(key, target, direction > 0);
  }

  function tabAt(target) {
    const link = target?.closest("a[data-nav]");
    return link && links.get(link.dataset.nav) === link ? link : null;
  }

  function clearPointer() {
    pointer?.target?.removeAttribute("data-drop-side");
    pointer?.link.removeAttribute("data-tab-dragging");
    if (pointer?.link.hasPointerCapture(pointer.id)) pointer.link.releasePointerCapture(pointer.id);
    pointer = null;
  }

  for (const link of links.values()) {
    link.draggable = false;
    link.setAttribute("aria-keyshortcuts", "Control+Shift+ArrowUp Control+Shift+ArrowDown Control+Shift+ArrowLeft Control+Shift+ArrowRight");
  }

  nav.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const link = tabAt(event.target);
    if (!link) return;
    suppressClick = false;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    pointer = {link, id:event.pointerId, x:event.clientX, y:event.clientY};
  });

  window.addEventListener("pointermove", (event) => {
    if (pointer?.id !== event.pointerId) return;
    if (!pointer.dragging) {
      const distance = compact.matches ? event.clientX - pointer.x : event.clientY - pointer.y;
      if (Math.abs(distance) < 8) return;
      pointer.dragging = suppressClick = true;
      pointer.link.dataset.tabDragging = "true";
      pointer.link.setPointerCapture(pointer.id);
    }
    const target = tabAt(document.elementFromPoint(event.clientX, event.clientY));
    pointer.target?.removeAttribute("data-drop-side");
    pointer.target = target !== pointer.link ? target : null;
    if (pointer.target) {
      const bounds = pointer.target.getBoundingClientRect();
      const offset = compact.matches ? event.clientX - (bounds.left + bounds.width / 2) : event.clientY - (bounds.top + bounds.height / 2);
      const order = getOrder();
      pointer.after = Math.abs(offset) < 3 ? order.indexOf(pointer.link.dataset.nav) < order.indexOf(pointer.target.dataset.nav) : offset > 0;
      pointer.target.dataset.dropSide = pointer.after ? "after" : "before";
    }
  });

  window.addEventListener("pointerup", (event) => {
    if (pointer?.id !== event.pointerId) return;
    const {link, target, after, dragging, x, y} = pointer;
    clearPointer();
    if (target) move(link.dataset.nav, target.dataset.nav, after);
    if (!dragging && event.pointerType === "touch" && Math.hypot(event.clientX - x, event.clientY - y) < 8 &&
        tabAt(document.elementFromPoint(event.clientX, event.clientY)) === link) {
      // Native taps can be suppressed immediately after moving a touched link.
      suppressClick = true;
      link.click();
    }
  });
  window.addEventListener("pointercancel", (event) => { if (pointer?.id === event.pointerId) clearPointer(); });
  window.addEventListener("blur", clearPointer);
  window.addEventListener("keydown", (event) => { if (event.key === "Escape") clearPointer(); });
  nav.addEventListener("contextmenu", clearPointer);
  nav.addEventListener("click", (event) => {
    if (suppressClick && (event.detail || event.pointerType === "touch")) {
      event.preventDefault();
      suppressClick = false;
    }
  });
  nav.addEventListener("keydown", (event) => {
    const link = tabAt(event.target);
    const direction = arrowSteps[event.key];
    if (!link || !direction || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    step(link.dataset.nav, direction);
  });

  return {applyOrder, step};
}
