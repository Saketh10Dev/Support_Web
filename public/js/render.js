export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
}

export function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value ?? "";
}

export function setDisabled(id, disabled) {
  const element = document.getElementById(id);
  if (element) element.disabled = Boolean(disabled);
}
