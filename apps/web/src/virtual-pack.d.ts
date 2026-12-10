declare module "virtual:pack" {
  /** Every pack the app plays, in directory order. A `pack` is unvalidated on purpose: only loadPack turns it into a Pack. */
  const packs: readonly import("./core/shelf").Listed[]
  export default packs
  /** True when EVENT_FACTORY_PACK chose the one pack: the app opens it directly, with no shelf. */
  export const solo: boolean
}
