declare module "#runtime" {
  export function getRuntime(): import("./backend/runtime").Runtime;
}
