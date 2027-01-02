// Handle suggestions for the sign-in form. They come from typeahead.waow.tech in the
// browser, and are only a convenience: typing a handle and submitting it still works
// when the service is slow, rate-limited, or down.
(() => {
  const input = document.getElementById("handle");
  const picker = input?.closest(".picker");
  const list = document.getElementById("handle-suggestions");
  const status = document.getElementById("handle-status");

  if (!(input instanceof HTMLInputElement) || !picker || !list || !status) return;

  const endpoint =
    "https://typeahead.waow.tech/xrpc/tech.waow.typeahead.searchActors";
  const limit = 6;
  const wait = 150;
  const minLength = 2;
  const unavailable =
    "Suggestions aren't available right now. You can still type your handle and sign in.";

  let actors = [];
  let active = -1;
  let timer = 0;
  let controller = null;
  let sequence = 0;
  let retryAt = 0;
  let pressingOutside = false;

  const normalized = () => input.value.trim().replace(/^@/, "");

  function showStatus(text) {
    status.textContent = text;
    status.hidden = text === "";
  }

  function closeList() {
    actors = [];
    active = -1;
    list.replaceChildren();
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function cancelPending() {
    sequence++;
    clearTimeout(timer);
    controller?.abort();
    controller = null;
  }

  function dismiss() {
    cancelPending();
    showStatus("");
    closeList();
  }

  function setActive(index) {
    active = index;
    const items = list.children;
    for (let i = 0; i < items.length; i++) {
      items[i].setAttribute("aria-selected", i === active ? "true" : "false");
    }
    const current = items[active];
    if (current) {
      input.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function moveActive(delta) {
    if (actors.length === 0) return;
    const next =
      active < 0
        ? delta > 0
          ? 0
          : actors.length - 1
        : (active + delta + actors.length) % actors.length;
    setActive(next);
  }

  function avatarUrl(value) {
    if (typeof value !== "string" || value.trim() === "") return "";
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function makeAvatar(actor, displayName) {
    const avatar = document.createElement("span");
    avatar.className = "suggestion-avatar";
    avatar.setAttribute("aria-hidden", "true");
    const label = displayName || actor.handle.trim();
    avatar.textContent = label.slice(0, 1).toUpperCase() || "?";

    const src = avatarUrl(actor.avatar);
    if (src !== "") {
      const image = new Image();
      image.alt = "";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("load", () => avatar.replaceChildren(image));
      image.src = src;
    }
    return avatar;
  }

  function choose(index) {
    const actor = actors[index];
    if (!actor) return;
    input.value = actor.handle;
    closeList();
    showStatus("");
    input.focus();
  }

  function render() {
    list.replaceChildren();
    if (actors.length === 0) {
      closeList();
      return;
    }
    actors.forEach((actor, index) => {
      const item = document.createElement("li");
      item.id = `handle-suggestion-${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");

      const displayName =
        typeof actor.displayName === "string" ? actor.displayName.trim() : "";
      item.append(makeAvatar(actor, displayName));

      const handle = document.createElement("span");
      handle.className = "suggestion-handle";
      handle.textContent = actor.handle;
      item.append(handle);

      if (displayName !== "") {
        const name = document.createElement("span");
        name.className = "suggestion-name";
        name.textContent = displayName;
        item.append(name);
      }

      // Keep the input focused while clicking an option, including on touch.
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", () => choose(index));
      list.append(item);
    });
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  async function search(value, id) {
    if (Date.now() < retryAt) {
      showStatus(unavailable);
      return;
    }

    const mine = new AbortController();
    controller = mine;
    try {
      const url = new URL(endpoint);
      url.searchParams.set("q", value);
      url.searchParams.set("limit", String(limit));
      const response = await fetch(url, { signal: mine.signal });

      if (response.status === 429) {
        const header = Number(response.headers.get("Retry-After"));
        const seconds = Number.isFinite(header) && header > 0 ? Math.min(header, 120) : 5;
        retryAt = Date.now() + seconds * 1000;
      }
      if (!response.ok) throw new Error(`typeahead returned ${response.status}`);

      const body = await response.json();
      if (id !== sequence || mine.signal.aborted) return;
      if (normalized() !== value) return;

      const found = Array.isArray(body.actors) ? body.actors : [];
      actors = found
        .filter(
          (actor) =>
            actor &&
            typeof actor.handle === "string" &&
            actor.handle.trim() !== "",
        )
        .slice(0, limit);
      active = -1;
      render();
    } catch {
      if (id !== sequence || mine.signal.aborted) return;
      closeList();
      showStatus(unavailable);
    } finally {
      if (controller === mine) controller = null;
    }
  }

  function onInput() {
    const value = normalized();
    dismiss();

    if (value.length < minLength) return;

    const id = sequence;
    timer = setTimeout(() => {
      timer = 0;
      search(value, id);
    }, wait);
  }

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (list.hidden || actors.length === 0) return;
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      if (!list.hidden && active >= 0 && actors[active]) {
        event.preventDefault();
        choose(active);
      }
    } else if (event.key === "Escape") {
      if (!list.hidden) event.preventDefault();
      dismiss();
    } else if (event.key === "Tab") {
      dismiss();
    }
  });

  // Wait for a completed outside click before collapsing the list, so the control
  // under the pointer doesn't move before its click lands. A focus move without a
  // press (Tab is handled above) dismisses immediately.
  document.addEventListener("pointerdown", (event) => {
    pressingOutside = !picker.contains(event.target);
    if (pressingOutside) cancelPending();
  });
  document.addEventListener("pointerup", () => {
    if (!pressingOutside) return;
    setTimeout(() => {
      if (!pressingOutside) return;
      pressingOutside = false;
      dismiss();
    }, 0);
  });
  document.addEventListener("pointercancel", () => {
    pressingOutside = false;
  });
  document.addEventListener("click", (event) => {
    pressingOutside = false;
    if (!picker.contains(event.target)) dismiss();
  });
  document.addEventListener("focusin", (event) => {
    if (picker.contains(event.target)) return;
    if (pressingOutside) {
      cancelPending();
    } else {
      dismiss();
    }
  });
})();
