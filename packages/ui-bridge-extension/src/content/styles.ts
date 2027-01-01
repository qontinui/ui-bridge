import { tokens } from '../design/tokens';

const { background, danger, field, highlight, role, status, tag, text } = tokens.color;
const { depth, radius } = tokens.space;
const { family, scale: size } = tokens.type;

/**
 * CSS styles for the content script shadow DOM.
 * Uses a dark theme consistent with the extension UI. The values come from
 * design/language.dtcg.json. They are written into the text, because a custom
 * property set on the host page's `:root` is not ours to define.
 */
export const INSPECTOR_STYLES = `
  /* ── Overlay highlight ── */
  .uib-overlay {
    position: fixed;
    pointer-events: none;
    z-index: 999999;
    border: 2px solid ${highlight.base};
    background: ${highlight.wash};
    transition: all 0.1s ease-out;
    border-radius: ${radius.sm};
    box-sizing: border-box;
  }

  .uib-overlay-label {
    position: absolute;
    top: -24px;
    left: 0;
    background: ${highlight.base};
    color: ${role['accent-text']};
    font-size: ${size.sm};
    font-family: ${family.code};
    line-height: 1;
    padding: 4px 8px;
    border-radius: ${radius.tab} ${radius.tab} 0 0;
    white-space: nowrap;
    max-width: 400px;
    overflow: hidden;
    text-overflow: ellipsis;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  /* ── Annotation status indicators ── */
  .uib-unannotated {
    outline: 2px dotted ${status.unannotated};
    outline-offset: 1px;
  }

  .uib-annotated {
    position: relative;
  }

  .uib-annotated::after {
    content: '';
    position: absolute;
    top: -3px;
    right: -3px;
    width: 8px;
    height: 8px;
    border-radius: ${radius.round};
    background: ${status.annotated};
    border: 1px solid ${role.surface};
  }

  .uib-status-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: ${radius.round};
    flex-shrink: 0;
  }

  .uib-status-dot--annotated {
    background: ${status.annotated};
  }

  .uib-status-dot--unannotated {
    background: ${status.unannotated};
  }

  /* ── Popover ── */
  .uib-popover {
    position: fixed;
    z-index: 999998;
    background: ${role.surface};
    border: 1px solid ${role.border};
    border-radius: ${radius.lg};
    box-shadow: ${depth.popover};
    min-width: 320px;
    max-width: 400px;
    font-family: ${family['on-page']};
    color: ${role.text};
    font-size: ${size.md};
    line-height: 1.4;
    overflow: hidden;
  }

  .uib-popover-header {
    background: ${background.secondary};
    padding: 10px 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid ${role.border};
  }

  .uib-popover-header-title {
    font-size: ${size.md};
    font-weight: 600;
    color: ${role.text};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 260px;
  }

  .uib-popover-header-close {
    background: none;
    border: none;
    color: ${role.muted};
    cursor: pointer;
    font-size: ${size['2xl']};
    line-height: 1;
    padding: 0 4px;
  }

  .uib-popover-header-close:hover {
    color: ${role.text};
  }

  .uib-popover-body {
    padding: 16px;
  }

  /* ── Form fields ── */
  .uib-field {
    margin-bottom: 12px;
  }

  .uib-field:last-child {
    margin-bottom: 0;
  }

  .uib-label {
    display: block;
    color: ${role.muted};
    font-size: ${size.xs};
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 4px;
  }

  .uib-input,
  .uib-textarea {
    width: 100%;
    background: ${role.field};
    border: 1px solid ${field.border};
    color: ${role['field-text']};
    border-radius: ${radius.md};
    padding: 6px 8px;
    font-size: ${size.md};
    font-family: inherit;
    line-height: 1.4;
    box-sizing: border-box;
    outline: none;
    transition: border-color 0.15s;
  }

  .uib-input:focus,
  .uib-textarea:focus {
    border-color: ${highlight.base};
  }

  .uib-textarea {
    min-height: 60px;
    resize: vertical;
  }

  .uib-select {
    width: 100%;
    background: ${role.field};
    border: 1px solid ${field.border};
    color: ${role['field-text']};
    border-radius: ${radius.md};
    padding: 6px 8px;
    font-size: ${size.md};
    font-family: inherit;
    box-sizing: border-box;
    outline: none;
    cursor: pointer;
    appearance: auto;
    transition: border-color 0.15s;
  }

  .uib-select:focus {
    border-color: ${highlight.base};
  }

  /* ── Tags ── */
  .uib-tag-input {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    background: ${role.field};
    border: 1px solid ${field.border};
    border-radius: ${radius.md};
    padding: 4px 6px;
    min-height: 32px;
    align-items: center;
    cursor: text;
    transition: border-color 0.15s;
  }

  .uib-tag-input:focus-within {
    border-color: ${highlight.base};
  }

  .uib-tag-input input {
    background: none;
    border: none;
    color: ${role['field-text']};
    font-size: ${size.md};
    font-family: inherit;
    outline: none;
    flex: 1;
    min-width: 60px;
    padding: 2px 0;
  }

  .uib-tag {
    display: inline-flex;
    align-items: center;
    background: ${tag.background};
    color: ${tag.text};
    padding: 2px 8px;
    border-radius: ${radius.md};
    font-size: ${size.xs};
    cursor: pointer;
    gap: 4px;
    white-space: nowrap;
    user-select: none;
  }

  .uib-tag:hover {
    background: ${tag['background-hover']};
  }

  .uib-tag-remove {
    font-size: ${size.lg};
    line-height: 1;
    opacity: 0.7;
  }

  .uib-tag:hover .uib-tag-remove {
    opacity: 1;
  }

  /* ── Buttons ── */
  .uib-btn {
    padding: 6px 16px;
    border-radius: ${radius.md};
    font-size: ${size.md};
    font-family: inherit;
    font-weight: 500;
    cursor: pointer;
    border: none;
    outline: none;
    transition: background-color 0.15s, opacity 0.15s;
    line-height: 1.4;
  }

  .uib-btn:hover {
    opacity: 0.9;
  }

  .uib-btn:active {
    opacity: 0.8;
  }

  .uib-btn-primary {
    background: ${role.accent};
    color: ${role['accent-text']};
  }

  .uib-btn-primary:hover {
    background: ${role['accent-hover']};
  }

  .uib-btn-secondary {
    background: ${role.control};
    color: ${role['control-text']};
  }

  .uib-btn-secondary:hover {
    background: ${role['control-hover']};
  }

  .uib-btn-danger {
    background: ${danger.base};
    color: ${role['accent-text']};
  }

  .uib-btn-danger:hover {
    background: ${danger.hover};
  }

  .uib-btn-group {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 16px;
  }

  /* ── Flash animation for highlight ── */
  @keyframes uib-flash {
    0%, 100% { border-color: ${highlight.base}; background: ${highlight.wash}; }
    50% { border-color: ${text.accent}; background: ${highlight.flash}; }
  }

  .uib-overlay--flash {
    animation: uib-flash 0.4s ease-in-out 3;
  }
`;
