import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachToPrompt,
  changePrompt,
  getPrompt,
  sendPrompt,
  usePrompts,
  type PromptOwner,
} from "../src/renderer/src/os/agent-prompts";
import type { BrowserWindowState, PagiBridge } from "../src/shared/contracts";

const left: PromptOwner = {
  workspaceId: "one",
  windowId: "left",
  threadId: "alpha",
};
const right: PromptOwner = {
  workspaceId: "one",
  windowId: "right",
  threadId: "beta",
};
function reset() {
  usePrompts.setState({ drafts: {}, focus: { key: "", revision: 0 } });
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
type Input = Parameters<PagiBridge["intelligence"]>[0];
function api(request: (input: Input) => Promise<any>, extra = {}) {
  return {
    request,
    save: async () => {},
    owns: () => true,
    sourceExists: () => true,
    ...extra,
  };
}

test("two panes send independently, including a focus change while the first request is waiting", async () => {
  reset();
  changePrompt(left, { text: "Left draft", skills: ["left-skill"] });
  changePrompt(right, { text: "Right draft", skills: ["right-skill"] });
  const gate = deferred(),
    entered = deferred(),
    requests: Input[] = [];
  const service = api(async (input) => {
    requests.push(input);
    if (input.action === "thread") return { state: "idle" };
    if (input.threadId === left.threadId) {
      entered.resolve();
      await gate.promise;
    }
  });
  const first = sendPrompt(left, service);
  await entered.promise;
  assert.equal(getPrompt(left).sending, true);
  assert.equal(getPrompt(right).sending, false);
  await sendPrompt(right, service);
  assert.equal(getPrompt(right).text, "");
  assert.equal(getPrompt(left).text, "Left draft");
  changePrompt(left, { text: "Next left draft" });
  gate.resolve();
  await first;
  assert.equal(getPrompt(left).text, "Next left draft");
  assert.deepEqual(
    requests
      .filter((r) => r.action === "start")
      .map((r) => [r.threadId, r.text, r.payload.skills]),
    [
      ["alpha", "Left draft", ["left-skill"]],
      ["beta", "Right draft", ["right-skill"]],
    ],
  );
});

test("double submit starts only one request for the same prompt", async () => {
  reset();
  changePrompt(left, { text: "Once" });
  const gate = deferred(),
    requests: Input[] = [];
  const service = api(
    async (input) => {
      requests.push(input);
      return { state: "idle" };
    },
    { save: () => gate.promise },
  );
  const first = sendPrompt(left, service);
  await sendPrompt(left, service);
  gate.resolve();
  await first;
  assert.equal(requests.filter((r) => r.action === "start").length, 1);
});

test("closed or moved ownership before dispatch preserves the draft and starts nothing", async () => {
  reset();
  changePrompt(left, { text: "Keep me" });
  let owns = true;
  const requests: Input[] = [];
  await sendPrompt(
    left,
    api(
      async (input) => {
        requests.push(input);
      },
      {
        save: async () => {
          owns = false;
        },
        owns: () => owns,
      },
    ),
  );
  assert.equal(requests.length, 0);
  assert.equal(getPrompt(left).text, "Keep me");
  assert.match(getPrompt(left).error, /closed, moved, or changed/);
});

test("a source that changes during lookup cannot redirect the pending request", async () => {
  reset();
  changePrompt(left, {
    text: "Read this",
    source: {
      id: "file",
      workspaceId: "one",
      kind: "document",
      url: "notes.md",
      refId: "notes.md",
      title: "Notes",
      pinned: false,
    },
  });
  let valid = true;
  const requests: Input[] = [];
  await sendPrompt(
    left,
    api(
      async (input) => {
        requests.push(input);
        valid = false;
        return { state: "idle" };
      },
      { sourceExists: () => valid },
    ),
  );
  assert.deepEqual(
    requests.map((r) => r.action),
    ["thread"],
  );
  assert.equal(getPrompt(left).text, "Read this");
});

test("closure during start cancels that conversation rather than another pane", async () => {
  reset();
  changePrompt(left, { text: "Start" });
  let valid = true;
  const requests: Input[] = [];
  await sendPrompt(
    left,
    api(
      async (input) => {
        requests.push(input);
        if (input.action === "start") valid = false;
        return { state: "idle" };
      },
      { owns: () => valid },
    ),
  );
  assert.deepEqual(
    requests.map((r) => [r.action, r.threadId]),
    [
      ["thread", "alpha"],
      ["start", "alpha"],
      ["cancel", "alpha"],
    ],
  );
  assert.equal(getPrompt(left).text, "Start");
});

test("failures preserve text, attachments and skills only on their owning prompt", async () => {
  reset();
  const attachment = {
    id: "a",
    name: "notes.txt",
    mime: "text/plain",
    size: 5,
  };
  changePrompt(left, {
    text: "Explain",
    attachments: [attachment],
    skills: ["review"],
  });
  changePrompt(right, { text: "Other" });
  await sendPrompt(
    left,
    api(async () => {
      throw new Error("Network unavailable");
    }),
  );
  assert.deepEqual(getPrompt(left).attachments, [attachment]);
  assert.deepEqual(getPrompt(left).skills, ["review"]);
  assert.equal(getPrompt(left).text, "Explain");
  assert.match(getPrompt(left).error, /Network unavailable/);
  assert.equal(getPrompt(right).error, "");
});

test("attachment completion stays with its original owner and rejects moved ownership", async () => {
  reset();
  const gate = deferred(),
    attachment = { id: "a", name: "notes.txt", mime: "text/plain", size: 5 };
  const picking = attachToPrompt(
    left,
    async () => {
      await gate.promise;
      return [attachment];
    },
    () => true,
  );
  assert.equal(getPrompt(left).attaching, true);
  assert.equal(getPrompt(right).attaching, false);
  gate.resolve();
  await picking;
  assert.deepEqual(getPrompt(left).attachments, [attachment]);
  assert.deepEqual(getPrompt(right).attachments, []);
  let owned = true;
  await attachToPrompt(
    right,
    async () => {
      owned = false;
      return [attachment];
    },
    () => owned,
  );
  assert.deepEqual(getPrompt(right).attachments, []);
  assert.equal(getPrompt(right).attaching, false);
});

test("busy follow-ups and blocked answers use their own thread and captured payload", async () => {
  reset();
  changePrompt(left, { text: "Follow up", skills: ["one"] });
  changePrompt(right, { text: "Yes" });
  const requests: Input[] = [];
  const service = api(async (input) => {
    requests.push(input);
    return input.threadId === left.threadId
      ? { state: "working" }
      : { state: "blocked", block: { id: "answer" } };
  });
  await sendPrompt(left, service);
  await sendPrompt(right, service);
  assert.deepEqual(
    requests
      .filter((r) => r.action !== "thread")
      .map((r) => [r.action, r.threadId]),
    [
      ["queue-add", "alpha"],
      ["resume", "beta"],
    ],
  );
  assert.deepEqual(
    requests.find((r) => r.action === "queue-add")?.payload.skills,
    ["one"],
  );
  assert.equal(requests.find((r) => r.action === "resume")?.blockId, "answer");
});

test("browser and document requests retain explicit source identity", async () => {
  reset();
  const browser = { ...left, browserWindowId: "page" };
  changePrompt(browser, { text: "Read page" });
  const source: BrowserWindowState = {
    id: "doc",
    workspaceId: "one",
    kind: "document",
    refId: "notes.md",
    url: "notes.md",
    title: "Notes",
    pinned: false,
  };
  changePrompt(right, { text: "Read notes", source });
  const requests: Input[] = [];
  const service = api(async (input) => {
    requests.push(input);
    return { state: "idle" };
  });
  await sendPrompt(browser, service);
  await sendPrompt(right, service);
  const starts = requests.filter((r) => r.action === "start");
  assert.equal(starts[0].browserWindowId, "page");
  assert.equal(starts[0].sourceWindowId, "page");
  assert.equal(
    getPrompt(right).source,
    undefined,
    "Committed context moves out of the removable pending-source chip",
  );
  assert.equal(starts[1].filePath, "notes.md");
  assert.equal(starts[1].browserWindowId, undefined);
});

test("voice sending preserves words when its target changes during preparation", async () => {
  reset();
  changePrompt(left, { text: "A voice request" });
  let current = true;
  const requests: Input[] = [];
  const service = api(async (input) => {
    requests.push(input);
    if (input.action === "thread") {
      current = false;
      return { state: "idle" };
    }
  });
  await sendPrompt(left, service, { valid: () => current });
  assert.deepEqual(
    requests.map((r) => r.action),
    ["thread"],
  );
  assert.equal(getPrompt(left).text, "A voice request");
  assert.match(getPrompt(left).error, /changed/);
});
test("an accepted voice request stays sent when focus changes during acceptance", async () => {
  for (const state of ["idle", "working", "blocked"]) {
    reset();
    changePrompt(left, { text: "Continue" });
    let current = true;
    const requests: Input[] = [];
    await sendPrompt(
      left,
      api(async (input) => {
        requests.push(input);
        if (input.action !== "thread") current = false;
        return {
          state,
          ...(state === "blocked"
            ? { block: { id: "question", options: ["Continue"] } }
            : {}),
        };
      }),
      { valid: () => current, blockId: "question" },
    );
    assert.equal(requests.length, 2);
    assert.equal(getPrompt(left).text, "");
    assert.equal(getPrompt(left).error, "");
    assert.ok(!requests.some((r) => r.action === "cancel"));
  }
});
test("voice approvals cannot answer a newer question or invent an approval option", async () => {
  for (const blockId of ["old-question", "new-question"]) {
    reset();
    changePrompt(left, {
      text: blockId === "old-question" ? "Allow this action" : "yes please",
    });
    const requests: Input[] = [];
    await sendPrompt(
      left,
      api(async (input) => {
        requests.push(input);
        return {
          state: "blocked",
          block: {
            id: "new-question",
            options: ["Allow this action", "Cancel"],
          },
        };
      }),
      { valid: () => true, blockId },
    );
    assert.deepEqual(
      requests.map((r) => r.action),
      ["thread"],
    );
    assert.match(getPrompt(left).error, /different answer/);
  }
});
