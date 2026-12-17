import { z } from "zod";
import { localProtocol } from "./local-vision";
import { nativeId } from "./mcp-contract";

const task = z.string().trim().min(1).max(8192);
const settings = z.object({ protocol: localProtocol, appId: nativeId, windowId: nativeId,
  port: z.number().int().min(1).max(65535), model: z.string().trim().min(1).max(256) }).strict();

export const reviewRequest = settings.extend({ task });
export const reviewSequence = settings.extend({ tasks: z.array(task).min(2).max(16) });
