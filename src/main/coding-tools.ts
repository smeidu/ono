import type { PiTool } from "./pi-protocol";
const object = (properties: object, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const codingTools: PiTool[] = [
  {
    name: "coding_run",
    description:
      "Run a program in this conversation’s coding folder. Git projects use an isolated copy; ordinary folders are edited directly. Routine commands run with filesystem protection and loopback-only networking. Package installation, publishing, Git writes and non-routine commands ask for exact approval and may access the network. Supply a program and argument array, no shell syntax. Results include a process id; use coding_poll until it finishes. Set background true for a development server (30 minute limit); otherwise 2 minute limit. Bind servers to 127.0.0.1; use a printed local preview URL with window_open.",
    parameters: object(
      {
        program: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        directory: { type: "string" },
        background: { type: "boolean" },
      },
      ["program", "args"],
    ),
  },
  {
    name: "coding_poll",
    description:
      "Read a command’s current output and exit status. Running commands can be polled again; never claim tests passed until exitCode is zero.",
    parameters: object({ id: { type: "string" } }, ["id"]),
  },
  {
    name: "coding_stop",
    description:
      "Stop a command or development server and its child processes.",
    parameters: object({ id: { type: "string" } }, ["id"]),
  },
  {
    name: "coding_changes",
    description:
      "Prepare a diff of the isolated copy for the user's Review changes control. The user applies it from ONO; this tool cannot apply or push changes. Ordinary folders already contain direct edits.",
    parameters: object({}),
  },
];
