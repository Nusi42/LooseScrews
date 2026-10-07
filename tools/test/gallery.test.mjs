// tools/browser-smoke/gallery.mjs: finding the integrated GPU's LUID in chrome://gpu (M4 D5).
import assert from "node:assert/strict";
import { test } from "node:test";

import { integratedLuidFromGpuPage } from "../browser-smoke/gallery.mjs";

// The parts of chrome://gpu the lookup reads (text as the page's shadow DOM walk yields it).
const PAGE = `
GPU0                             : VENDOR= 0x10de, DEVICE=0x0001 [Example Discrete GPU], SUBSYS=0x00000000, REV=1, LUID={0,1001}, DRIVER_VENDOR=Example, DRIVER_VERSION=1.0.0.1 *ACTIVE*
GPU1                             : VENDOR= 0x1002, DEVICE=0x0002 [Example Integrated Graphics], SUBSYS=0x00000000, REV=1, LUID={0,1002}, DRIVER_VERSION=1.0.0.2
GPU2                             : VENDOR= 0x1414, DEVICE=0x008c [Microsoft Basic Render Driver], LUID={0,1003}, DRIVER_VERSION=10.0.0.1
Dawn Info
=========
<Discrete GPU> D3D12 backend - Example Discrete GPU
-------------------------------------------------------
[WebGPU Status]
<Integrated GPU> D3D12 backend - Example Integrated Graphics
---------------------------------------------------------
[WebGPU Status]
* Available
`;

test("the integrated GPU's LUID comes from its GPUn line, matched by Dawn's adapter name", () => {
  assert.equal(integratedLuidFromGpuPage(PAGE), "0,1002");
});

test("no integrated GPU in Dawn's list: no LUID", () => {
  assert.equal(integratedLuidFromGpuPage(PAGE.replace("<Integrated GPU> D3D12 backend - Example Integrated Graphics", "")), null);
  assert.equal(integratedLuidFromGpuPage(""), null);
});
