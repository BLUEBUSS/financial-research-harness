import { useEffect, type RefObject } from "react";

export function useBeforeUnloadGuard(dirtyRef: RefObject<boolean>): void {
  useEffect(() => {
    const preventUnsavedUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnsavedUnload);
    return () => window.removeEventListener("beforeunload", preventUnsavedUnload);
  }, [dirtyRef]);
}
