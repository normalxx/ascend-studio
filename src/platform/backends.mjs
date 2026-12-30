// Keep the UI, adapter validation, headless runner and build tool on one set of IDs.
// An entry denotes a build target. Only a matching --probe result enables it.
export const backends = Object.freeze({
  cuda:   {label:'CUDA',    device:/^CUDA\d+$/},
  hip:    {label:'ROCm',    device:/^ROCm\d+$/},
  sycl:   {label:'SYCL',    device:/^SYCL\d+$/},
  metal:  {label:'Metal',   device:/^(MTL|Metal)\d+$/},
  vulkan: {label:'Vulkan',  device:/^Vulkan\d+$/},
  musa:   {label:'MUSA',    device:/^MUSA\d+$/},
  cann:   {label:'CANN',    device:/^CANN\d+$/},
  openvino:{label:'OpenVINO',device:/^OV(?:CPU|NPU|GPU)(?:\.[0-9]{1,3})?$/},
  opencl: {label:'OpenCL',  device:/^GPUOpenCL$|^OpenCL\d*$/},
  cpu:    {label:'CPU',     device:/^CPU$/}
})

export function hostBackends(os) {
  const list = {
    win32:['cuda','hip','sycl','vulkan','opencl','openvino','cpu'],
    darwin:['metal','cpu'],
    linux:['cuda','hip','sycl','musa','cann','vulkan','opencl','openvino','cpu']
  }
  if (!Object.hasOwn(list,os)) throw Error('Unsupported graph host')
  return Object.freeze(list[os])
}
