import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentProjects } from "./projects";

export const filesystemEnvironment = createFilesystemEnvironmentAtoms(
  connectionAtomRuntime,
  (ref) => environmentProjects.projectAtom(ref),
);
