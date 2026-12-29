import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CitedAnswer } from "../src/renderer/src/components/CitedAnswer";
import {
  AttachmentList,
  QuestionCard,
  QueueCard,
  MessageActions,
} from "../src/renderer/src/components/AgentConversation";
import { agentCostLabel } from "../src/renderer/src/os/agent-state";
import { AgentStatus } from "../src/renderer/src/components/AgentStatus";

const html = (component: React.ReactElement) => renderToStaticMarkup(component);

test("rich agent text renders real nested lists, code and tables without executing HTML or fetching remote images", () => {
  const output = html(
    React.createElement(CitedAnswer, {
      workspaceId: "hq",
      fallback:
        "## A plan\n\n- First\n  - Nested\n- Next\n\n| Item | State |\n| --- | --- |\n| page | ready |\n\n```js\nconst n = 1;\n```\n\n![tracking image](https://example.com/track.png)\n\n<script>alert('unsafe')</script>\n\n[bad](javascript:alert(1))",
    }),
  );
  assert.match(output, /<h2>A plan<\/h2>/);
  assert.match(output, /<ul>[\s\S]*<ul>/);
  assert.match(output, /<table>/);
  assert.match(output, /<pre><code/);
  assert.doesNotMatch(output, /<script|<img|href="javascript:/);
});

test("required choices have accessible buttons and suppress custom entry only when requested", () => {
  const output = html(
    React.createElement(QuestionCard, {
      workspaceId: "hq",
      threadId: "one",
      block: {
        id: "question",
        prompt: "Choose a direction",
        options: ["Calm", "Vibrant"],
        allowCustom: false,
      },
    }),
  );
  assert.match(output, /aria-label="Agent question"/);
  assert.match(output, />Calm<\/button>/);
  assert.match(output, />Vibrant<\/button>/);
  assert.doesNotMatch(output, /<textarea/);
  const custom = html(
    React.createElement(QuestionCard, {
      workspaceId: "hq",
      threadId: "one",
      block: { id: "custom", prompt: "What else?", options: [] },
    }),
  );
  assert.match(custom, /<textarea/);
  assert.match(custom, /Send answer/);
});

test("held queue offers explicit continuation while running queue waits for completion", () => {
  const queue = [{ id: "q1", text: "Review accessibility", state: "held" }];
  const stopped = html(
    React.createElement(QueueCard, {
      queue,
      workspaceId: "hq",
      threadId: "one",
      running: false,
    }),
  );
  assert.match(stopped, /Held until you continue/);
  assert.match(stopped, /Continue queued messages/);
  const running = html(
    React.createElement(QueueCard, {
      queue,
      workspaceId: "hq",
      threadId: "one",
      running: true,
    }),
  );
  assert.match(running, /After this run/);
  assert.doesNotMatch(running, /Continue queued messages/);
});

test("status is understandable without motion or color and attachment URLs cannot track readers", () => {
  assert.match(
    html(React.createElement(AgentStatus, { state: "blocked" })),
    /Agent · Your reply is needed/,
  );
  assert.match(
    html(React.createElement(AgentStatus, { state: "working" })),
    /Agent · Thinking/,
  );
  const output = html(
    React.createElement(AttachmentList, {
      items: [
        {
          id: "one",
          name: "notes.png",
          mime: "image/png",
          size: 1024,
          preview: "https://example.com/tracker.png",
        },
      ],
    }),
  );
  assert.doesNotMatch(output, /<img/);
  assert.match(output, /notes.png/);
});

test("revision actions stay available to keyboards and are disabled while an agent is active", () => {
  const output = html(
    React.createElement(MessageActions, {
      workspaceId: "hq",
      threadId: "one",
      index: 0,
      message: { role: "assistant", text: "Done" },
      disabled: true,
    }),
  );
  assert.match(output, /disabled=""/);
  assert.match(output, /Branch from here/);
  assert.match(output, /Retry/);
});

test("usage labels distinguish unpriced activity from zero cost", () => {
  assert.equal(
    agentCostLabel({ estimatedCost: 0, unpriced: 1 }),
    "Cost unavailable",
  );
  assert.equal(
    agentCostLabel({ estimatedCost: 0.12, unpriced: 1 }),
    "~$0.1200 + unpriced usage",
  );
  assert.equal(agentCostLabel({ estimatedCost: 0, unpriced: 0 }), "~$0.0000");
  assert.equal(agentCostLabel({}), "Cost unavailable");
});
