// Small line icons, one per agent plus a neutral one for the platform itself. Drawn in the current text colour, so the page's
// colour tokens decide how they look. Always decorative: the agent's name is written next to them or in the label around them.
const PATHS: Record<string, string> = {
  sales: '<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="8" cy="8" r="1.5"/>', // a price tag
  admin: '<path d="M3 6h6l2 2h10v11H3z"/>', // a folder
  secretary: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/>', // a calendar
  marketing: '<path d="M3 10v4h4l8 5V5L7 10H3z"/><path d="M18 9a4 4 0 010 6"/>', // a megaphone
  strategy: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-2 6-4 0 2-6z"/>', // a compass
  research: '<circle cx="11" cy="11" r="6"/><path d="M16 16l5 5"/>', // a magnifier
  builder: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4z"/>', // blocks
  helper: '<circle cx="12" cy="12" r="4"/>', // the platform itself (no agent chose to answer)
  attach: '<path d="M21 11l-9 9a5 5 0 01-7-7l9-9a3.5 3.5 0 015 5l-9 9a2 2 0 01-3-3l8-8"/>', // a paperclip
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>', // a microphone
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>', // an up arrow
};

export const icon = (name: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] ?? PATHS.helper}</svg>`;
