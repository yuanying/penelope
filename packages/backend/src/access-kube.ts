import type { KubeRequest } from "@penelope/contract/access";

import type { AccessKind } from "./access.ts";

export function kubeAccess({ permission }: KubeRequest): AccessKind {
  return {
    details(duration) {
      return {
        title: `kube: ${permission}（${duration}）`,
        fields: [
          { label: "権限", value: permission, claimed: false },
          { label: "長さ", value: duration, claimed: false },
        ],
      };
    },
    grant(answer) {
      if (answer.kind !== "kube" || answer.kube.permission !== permission) return;
      return {
        payload: { permission, context: answer.kube.context },
        notice: "This grant may take tens of seconds to take effect, sometimes around 90 seconds.",
      };
    },
  };
}
