import type { PagiBridge } from "../../shared/contracts";
declare global {
  interface Window {
    pagi: PagiBridge;
  }
}
