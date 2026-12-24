// Where a message's action menu goes. It floats over the chat, so opening it never moves a message,
// and it stays off the message it belongs to and off the spot that was pressed: the reader can
// always see which message they chose, and nothing in the menu starts out under their thumb.

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface MenuPlacementInput {
  /** The part of the screen the menu may use. */
  readonly area: Box;
  /** The visible part of the message. */
  readonly message: Box;
  /** Where the finger or pointer went down, or null when a button or key opened the menu. */
  readonly press: { readonly x: number; readonly y: number } | null;
  readonly menu: { readonly width: number; readonly height: number };
  /** The side the message hugs: the menu lines up with that edge. */
  readonly align: "left" | "right";
}

export interface MenuPlacement {
  readonly left: number;
  readonly top: number;
  /** Set when the menu is taller than the room there is, and must scroll inside itself. */
  readonly maxHeight: number | null;
}

/** Clear space between the menu and the message, and between the menu and the screen's edge. */
const GAP_PX = 8;
/** Half the height kept clear around a fingertip. */
const FINGER_PX = 32;
/** Less room than this beside a message is no use for a menu, even a scrolling one. */
const MIN_ROOM_PX = 160;

export function placeMenu(input: MenuPlacementInput): MenuPlacement {
  const { area, message, press, menu, align } = input;
  // A keyboard or viewport pan can move the whole message or the original press out of view.
  const clampY = (y: number): number => Math.min(area.bottom, Math.max(area.top, y));
  let clearTop = clampY(message.top);
  let clearBottom = clampY(message.bottom);
  const room = (): { above: number; below: number } => ({
    above: clearTop - GAP_PX - (area.top + GAP_PX),
    below: area.bottom - GAP_PX - (clearBottom + GAP_PX),
  });
  let { above, below } = room();
  if (above < menu.height && below < menu.height) {
    const left = message.left - GAP_PX - menu.width;
    const right = message.right + GAP_PX;
    const fitsLeft = left >= area.left + GAP_PX;
    const fitsRight = right + menu.width <= area.right - GAP_PX;
    const available = area.bottom - area.top - 2 * GAP_PX;
    if (available > 0 && (fitsLeft || fitsRight)) {
      const height = Math.min(available, menu.height);
      return {
        left: fitsLeft && (align === "left" || !fitsRight) ? left : right,
        top: Math.max(area.top + GAP_PX, Math.min(clearTop, area.bottom - GAP_PX - height)),
        maxHeight: height < menu.height ? height : null,
      };
    }
  }
  if (Math.max(above, below) < Math.min(menu.height, MIN_ROOM_PX)) {
    // The message fills the screen. Cover some of it, but never the place that was pressed; with
    // no press, keep its first line in view.
    const y = press?.y ?? clearTop;
    clearTop = clampY(y - FINGER_PX);
    clearBottom = clampY(y + FINGER_PX);
    ({ above, below } = room());
  }
  const goBelow = below >= menu.height || (above < menu.height && below >= above);
  const available = Math.max(0, goBelow ? below : above);
  const height = Math.min(menu.height, available);
  const top = goBelow ? clearBottom + GAP_PX : clearTop - GAP_PX - height;

  const wanted = align === "right" ? message.right - menu.width : message.left;
  const maxLeft = area.right - GAP_PX - menu.width;
  const left = Math.max(area.left + GAP_PX, Math.min(wanted, maxLeft));
  return { left, top, maxHeight: menu.height > available ? available : null };
}
