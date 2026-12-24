import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { useUi } from "./ui.js";

/**
 * PRD FR-PL-5: global auto, switched from the sidebar, the command palette
 * and the settings. A step it already approved stays approved after an undo.
 */
export function useGlobalAuto() {
  const api = useApi();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const save = useMutation({
    mutationFn: (globalAuto: boolean) => api.updateSettings({ globalAuto }),
    onSuccess: (saved) => {
      queryClient.setQueryData(["settings"], saved);
      toast({
        text: saved.globalAuto ? "Global auto is on" : "Global auto is off",
        detail: saved.globalAuto
          ? "New steps pass their gate without you"
          : "Each step follows its own mode again",
        action: { label: "Undo", run: () => save.mutate(!saved.globalAuto) },
      });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "Global auto did not change",
        detail: error.message,
      }),
  });
  return {
    settings,
    on: settings.data?.globalAuto,
    pending: save.isPending,
    set: (globalAuto: boolean) => save.mutate(globalAuto),
  };
}
