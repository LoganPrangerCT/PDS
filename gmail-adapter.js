(() => {
  const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
  const ROW = 'tr.zA, [role="row"][data-legacy-thread-id]';
  const ROW_ID_ATTRS = ["data-legacy-thread-id", "data-legacy-last-message-id", "data-legacy-message-id"];

  function accountEmails() {
    const control = document.querySelector('header [aria-label^="Google Account:"], [role="banner"] [aria-label^="Google Account:"], a[href^="https://accounts.google.com/SignOutOptions"][aria-label]');
    const address = control?.getAttribute("aria-label").match(EMAIL)?.at(-1)
      || document.title.match(new RegExp(` - (${EMAIL.source}) - Gmail$`, "i"))?.[1];
    return address ? [address.toLowerCase()] : [];
  }

  function rows() {
    return [...document.querySelectorAll(ROW)].map(row => {
      const nodes = [row, ...row.querySelectorAll(ROW_ID_ATTRS.map(attr => `[${attr}]`).join(","))];
      const ids = new Set(nodes.flatMap(node => ROW_ID_ATTRS.map(attr => node.getAttribute(attr))).filter(Boolean));
      return {row, ids, target: row.querySelector(".y6") || row.querySelector("td:not(:first-child)") || row};
    });
  }

  function openMessages() {
    return [...document.querySelectorAll(".adn[data-legacy-message-id]")].map(container => ({
      container,
      id: container.getAttribute("data-legacy-message-id"),
      target: container.querySelector("h3.iw") || container.querySelector(".gE") || container
    })).filter(item => item.id);
  }

  globalThis.CapstoneGmail = {accountEmails, rows, openMessages};
})();
