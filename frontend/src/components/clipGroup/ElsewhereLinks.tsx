import { Link, useLocation } from "react-router-dom";
import type { ClipCrossItem } from "../../api/clips";
import { elsewhere } from "../../lib/clipGroups";

export interface ElsewhereLinksProps {
  clip: Pick<ClipCrossItem, "id" | "aspect" | "group">;
  items: ClipCrossItem[];
}

/** Links to a primary clip's versions that currently live in other list pages. */
export function ElsewhereLinks({ clip, items }: ElsewhereLinksProps) {
  const { pathname } = useLocation();
  // A version of this same page is only missing because of a filter, so a link here would lead nowhere.
  const links = elsewhere(clip, items).filter((link) => link.to.split("?")[0] !== pathname);
  if (links.length === 0) return null;
  return (
    <span className="elsewhere-links">
      {links.map((link) => (
        <Link
          key={link.to}
          to={link.to}
          className="link-act is-sub"
          onClick={(e) => e.stopPropagation()}
        >
          {link.label}
        </Link>
      ))}
    </span>
  );
}
