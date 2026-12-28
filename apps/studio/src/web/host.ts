import { hostWords } from "@media/schema";
import { useStatus } from "./live.js";

/** The words for where the worker runs (POC-7). */
export const useHostWords = () => hostWords(useStatus().data?.server);
