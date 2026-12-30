# Local Ollama acceptance

Studio connects to an existing Ollama installation. It does not install a model, sign in, or run a probe on save. Use **Test request** and **Test tools** separately. Each probe sends a short inference request. A valid tool response is inspected without executing a tool. Stop the probe with its active button. Editing the connection or closing the dialog also aborts the pending request. A service may already have started work.

The displayed time is the elapsed request time, including the local model information check. Expand a successful result for the server total, model load, prompt evaluation and generation when available. These are the [Ollama timing fields](https://docs.ollama.com/api/chat) converted to milliseconds. Do not interpret the difference as a pure network latency measurement.

## Opt-in test

Use a trusted machine and a tool-capable local GGUF served on loopback. Set `ASCEND_OLLAMA_MODEL` to the installed tag. Set `ASCEND_OLLAMA_URL` if the server uses a different port. Then run `node tests/hardware/ollama.mjs`. The test uses synthetic data in a temporary workspace. It approves one diff to the test module and runs four held-out assertions in a separate Node process with restricted permissions. Only run this test with a trusted model and server. Node permissions do not provide OS-level isolation.

## Windows measurements

Ollama 0.40.26, private loopback service with cloud disabled, Qwen3.5 Q4_K_M, 8,192-token context, RTX 5060 Ti 8 GiB. The first execution of the newly unpacked runtime took 55,612 ms for a short reply and 31,063 ms for the first tool probe. The table reports a subsequent service restart for each model.

| Model | First reply | Server load | Same request warm | Tool probe | Edit, checks and undo |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4B | 2,685 ms | 2,541 ms | 69 ms | 494 ms | 4,378 ms |
| 9B | 3,358 ms | 3,191 ms | 87 ms | 728 ms | 8,288 ms |

Both models discovered their local tag, answered a text probe, returned the expected structured tool request, read the module, fixed the quantity calculation, passed the four checks and restored the original. The measurements are individual observations on this host. Startup, weights, drivers, cache state and hardware all affect latency. No external inference account was used.

### Thinking and output limits

For a local Ollama model, **Model settings → Reasoning effort** offers **Off
or minimum** and **Model default**. The default request prefers `think: false`.
For a model advertising named levels only, Studio selects an advertised
`none`, `minimal` or `low` when available. **Model default** omits the field.
A model may still require some reasoning. The connection probe uses the
short-response setting regardless of your saved preference. See the
[Ollama thinking API](https://docs.ollama.com/capabilities/thinking).

Hidden thinking and tool generation can share a generation budget. If a
response ends at the limit without a complete tool batch, Studio does not
execute the partial call or append ordinary prose to its arguments.

### Real editor workflow

With the one-file correction and local agent CLI changes present, the
Qwen3.5 9B test previously hit its 2,730-token limit on the second request
without a usable edit. On the same PC and Ollama service version, rerunning
with thinking off and the original cap passed three consecutive times for
both Qwen3.5 Q4_K_M sizes. Each trial started a fresh isolated model service.

| Model | Trials passed | Model requests per task | Median first tool | Median task duration |
| --- | ---: | ---: | ---: | ---: |
| 4B | 3/3 | 3 | 3.55 s | 5.42 s |
| 9B | 3/3 | 3 | 4.31 s | 7.21 s |

These CLI timings include the service loading its weights on demand.
Every run applied one reviewed edit, compared the saved contents, passed
five independent behavioral checks and restored the file on restart.
The test uses immediate scripted approval for that exact change. Different
model templates or slower human review can change these timings.
