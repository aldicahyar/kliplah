import { readNameLabel } from "../lib/nameLabel";
import { isRecord } from "../lib/overlayEdit";
import { TITLE_PANEL_LOOKS, readTitlePanel } from "../lib/titlePanel";

/** Apply one title-panel look (and its paired name-label look, preserving x/y), or `null` to turn the panel off. */
export function withPanelLook(
  style: Record<string, unknown>,
  lookId: string | null,
): Record<string, unknown> {
  if (lookId === null) {
    const current = readTitlePanel(style);
    return {
      ...style,
      title_panel: {
        enabled: false,
        look: current.look,
        font_family: current.fontFamily,
        size: current.size,
        background: current.background,
        color: current.color,
        accent: current.accent,
      },
    };
  }
  const look = TITLE_PANEL_LOOKS.get(lookId);
  if (!look) return style;
  const label = readNameLabel(style);
  return {
    ...style,
    title_panel: {
      enabled: true,
      look: look.id,
      font_family: look.panel.font_family,
      size: look.panel.size,
      background: look.panel.background,
      color: look.panel.color,
      accent: look.panel.accent,
    },
    name_label: {
      look: look.id,
      font_family: label.fontFamily,
      size: label.size,
      background: look.name_label.background,
      color: look.name_label.color,
      accent: look.name_label.accent,
      x: label.x,
      y: label.y,
    },
  };
}

/** Templates whose panel is off leave the clip's panel, label look, and label position untouched. */
export function keepPanel(
  templateStyle: Record<string, unknown>,
  currentStyle: Record<string, unknown>,
): Record<string, unknown> {
  const tplPanel = isRecord(templateStyle.title_panel) ? templateStyle.title_panel : null;
  if (!tplPanel || tplPanel.enabled !== true) {
    const next = { ...templateStyle };
    if (isRecord(currentStyle.title_panel)) next.title_panel = currentStyle.title_panel;
    else delete next.title_panel;
    if (isRecord(currentStyle.name_label)) next.name_label = currentStyle.name_label;
    else delete next.name_label;
    return next;
  }
  if (!isRecord(templateStyle.name_label) || !isRecord(currentStyle.name_label)) {
    return templateStyle;
  }
  return {
    ...templateStyle,
    name_label: {
      ...templateStyle.name_label,
      x: currentStyle.name_label.x ?? null,
      y: currentStyle.name_label.y ?? null,
    },
  };
}
