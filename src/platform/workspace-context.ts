import { createContext, useContext } from "react";
import { workspaceRequest } from "./workspace";

export const WorkspaceContext = createContext({
  request: workspaceRequest,
  example: false,
});

export function useWorkspaceAccess() {
  return useContext(WorkspaceContext);
}
