import type { SVGProps } from "react";

type Props = SVGProps<SVGSVGElement>;
const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const FoldIcon = (props: Props) => (
  <svg {...base} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16M9 10l2 2-2 2" />
  </svg>
);
export const ClockIcon = (props: Props) => (
  <svg {...base} {...props}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);
export const ApprovalIcon = (props: Props) => (
  <svg {...base} {...props}>
    <rect x="4" y="4" width="16" height="18" rx="3" />
    <rect x="9" y="2" width="6" height="4" rx="1" />
    <path d="m8 13 3 3 5-6" />
  </svg>
);
export const EyeIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
export const EnterIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M13 4h6v16h-6" />
    <path d="M4 12h10" />
    <path d="m10 8 4 4-4 4" />
  </svg>
);
export const LeaveIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M11 4H5v16h6" />
    <path d="M10 12h10" />
    <path d="m16 8 4 4-4 4" />
  </svg>
);
export const BackIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="m15 6-6 6 6 6" />
  </svg>
);
export const ForwardIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);
export const PeopleIcon = (props: Props) => (
  <svg {...base} {...props}>
    <circle cx="9" cy="8" r="3" />
    <path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m1-15a3 3 0 0 1 0 6m2 3a4 4 0 0 1 3 4v2" />
  </svg>
);
export const MoonIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
  </svg>
);
export const WarningIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M12 4 2.5 20h19L12 4Z" />
    <path d="M12 10v4M12 17v.5" />
  </svg>
);
export const ExternalIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M14 5h5v5" />
    <path d="M19 5 11 13" />
    <path d="M18 14v5H5V6h5" />
  </svg>
);
export const ReconnectIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 4v5h-5" />
  </svg>
);
export const PinIcon = (props: Props) => (
  <svg {...base} {...props}>
    <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z" />
    <circle cx="12" cy="9.5" r="2.5" />
  </svg>
);
export const TogetherIcon = (props: Props) => (
  <svg {...base} {...props}>
    <circle cx="9" cy="12" r="5" />
    <circle cx="15" cy="12" r="5" />
  </svg>
);
export const PhoneIcon = (props: Props) => (
  <svg {...base} {...props}>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M11 18.5h2" />
  </svg>
);
