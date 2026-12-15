import type { ReactNode } from "react";
import { Status } from "./ProjectUI";

export function ExampleEdit({
  field,
  status,
  tone,
  note,
  children,
}: {
  field: string;
  status: string;
  tone: "success" | "warning" | "info";
  note?: string;
  children: ReactNode;
}) {
  return (
    <li className={"kx-example-edit kx-example-edit-" + tone}>
      <div className="kx-example-edit-heading">
        <strong>{field}</strong>
        <Status tone={tone}>{status}</Status>
      </div>
      <p>{children}</p>
      {note && <p className="kx-meta">{note}</p>}
    </li>
  );
}
