import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Tokenizer } from '@huggingface/tokenizers'
import ort from 'onnxruntime-node'

const path = (file) =>
  fileURLToPath(new URL('./model/' + file, import.meta.url))
const read = async (file) => JSON.parse(await readFile(path(file), 'utf8'))
const tokenizer = new Tokenizer(
  await read('tokenizer.json'),
  await read('tokenizer_config.json'),
)
const model = await ort.InferenceSession.create(path('model_quantized.onnx'), {
  executionProviders: ['cpu'],
  intraOpNumThreads: 2,
  interOpNumThreads: 1,
  graphOptimizationLevel: 'all',
})
async function encode(text) {
  const raw = tokenizer.encode(
    'query: ' + String(text).normalize('NFKC').slice(0, 1800),
  ).ids
  const ids = raw.length > 512 ? [...raw.slice(0, 511), raw.at(-1)] : raw
  const tensor = (values) =>
    new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, ids.length])
  const { last_hidden_state: out } = await model.run({
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1)),
    token_type_ids: tensor(ids.map(() => 0)),
  })
  if (out.dims[2] !== 384) throw Error('unexpected tensor')
  const vec = new Float32Array(384)
  for (let i = 0; i < out.data.length; i++) vec[i % 384] += out.data[i]
  const norm = Math.hypot(...vec)
  if (!(norm > 0)) throw Error('invalid norm')
  for (let j = 0; j < 384; j++) vec[j] /= norm
  return Buffer.from(vec.buffer).toString('base64')
}
for await (const line of createInterface({
  input: process.stdin,
  terminal: false,
})) {
  try {
    const texts = JSON.parse(line)
    if (!Array.isArray(texts) || texts.length > 305) throw Error()
    const result = []
    for (const text of texts) result.push(await encode(text))
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch {
    process.stdout.write('null\n')
  }
}
