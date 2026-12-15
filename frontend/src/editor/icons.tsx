import type { SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children">;

const BASE_PROPS: SVGProps<SVGSVGElement> = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "square",
  strokeLinejoin: "miter",
  "aria-hidden": true,
};

export function IconToStart(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <line x1="3.5" y1="3.5" x2="3.5" y2="12.5" />
      <polygon points="12.5,3.5 6.5,8 12.5,12.5" />
    </svg>
  );
}

export function IconStepBack(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <polyline points="8.5,4 4.5,8 8.5,12" />
      <line x1="11.5" y1="4" x2="11.5" y2="12" />
    </svg>
  );
}

export function IconPlay(props: IconProps) {
  return (
    <svg {...BASE_PROPS} stroke="none" fill="currentColor" {...props}>
      <polygon points="4.5,3 13,8 4.5,13" />
    </svg>
  );
}

export function IconPause(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <line x1="5.5" y1="3.5" x2="5.5" y2="12.5" />
      <line x1="10.5" y1="3.5" x2="10.5" y2="12.5" />
    </svg>
  );
}

export function IconStepForward(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <line x1="4.5" y1="4" x2="4.5" y2="12" />
      <polyline points="7.5,4 11.5,8 7.5,12" />
    </svg>
  );
}

export function IconMinus(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <line x1="3.5" y1="8" x2="12.5" y2="8" />
    </svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <svg {...BASE_PROPS} {...props}>
      <line x1="3.5" y1="8" x2="12.5" y2="8" />
      <line x1="8" y1="3.5" x2="8" y2="12.5" />
    </svg>
  );
}
