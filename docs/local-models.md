# Local AI on your Mac

ONO connects to a server that exposes OpenAI-compatible model listing and
streaming chat completions. You manage model files, memory use, context length
and reasoning settings in that server. ONO never downloads model weights.

## Connect a server

1. Load a chat model such as Qwen3.6 35B-A3B and start the server. Check its
   address. For example, a server using port 1234 can use `http://127.0.0.1:1234`.
2. Open **Settings → Intelligence → Local AI**. Enter the server address.
   ONO accepts `localhost`, `127.0.0.1` or `[::1]` and adds `/v1` when needed.
3. If the server requires authentication, expand **API key · optional**. Choose
   secure storage or keep the key only for this session. A blank field retains
   an existing key for the same address. **Connect without the saved key**
   removes it after a successful test. A keyless server receives no authorization header.
4. Choose **Test connection & refresh models**, select a model, then choose
   **Use for new agents**. To switch an existing conversation, open its
   connection menu and select **Local AI** and the model for the next message.

A local connection requires no cloud account. ONO refuses redirects and does
not reuse a key automatically at a different server address. A failed
connection test preserves the previous settings. If a server stops,
ONO keeps the conversation on that server until you explicitly switch.

## What the server needs

ONO reads `/v1/models` and sends requests to `/v1/chat/completions`.
Optional `/api/v1/models` metadata can identify loaded instances, context
size and model capabilities. ONO filters out known non-chat models and checks
availability again before each run. If the server omits the loaded context
size, ONO assumes 8,192 tokens. Vision requires explicit support.

For project and browser tasks, choose a model and server template that handle
streaming tool calls. The same project permissions, approvals and Stop control
apply. Local inference has zero API charges in ONO’s usage ledger. Browser
search still contacts websites. Speech and image generation use separate
connections.

On restart, ONO restores the selected model, saved conversations and the last
model list. It checks the server in the background when credentials are
available. Enter a session-only key again after restarting. To continue a
conversation after changing servers, restore its original address or select
the new connection explicitly.

## Check the connection

Try a short prompt, then ask the agent to read a disposable file in a project
with read access. Stop a response and reopen ONO to verify persistence. Stop
the server and retry a prompt to check the connection error. Start the server
again and refresh the list.

The automated fixture checks authenticated and keyless connections, tool
calls, permissions, streaming, cancellation and restart. Actual model speed
and tool quality depend on the weights, quantization, template and hardware.
The fixture does not benchmark Qwen3.6 on the target MacBook.

Run the background check after a local production build.

```sh
node scripts/check-lmstudio.mjs
# To check the executable from a verified extracted ZIP
node scripts/check-lmstudio.mjs /path/to/ONO.app/Contents/MacOS/ONO
```

The check uses disposable profiles, mock Keychain and hidden/unfocused windows,
and performs no cloud inference or model download.
