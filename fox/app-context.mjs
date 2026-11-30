// Shared state of the running browser. main.mjs fills it with live getters (see its
// ctx-bindings block) so feature modules can reach services and helpers at call time.
export const ctx = {};
