import type { WebApproval } from "../approvals/web-approvals.js";
import type { createAgentTaskServices } from "../tasks/agent-task-services.js";
import {
  createExecutionHistory,
  type ExecutionDetail,
} from "../tasks/execution-history.js";
import type { TaskStore } from "../tasks/task-queue.js";

export interface ChatExchange extends ExecutionDetail {
  attachment: boolean;
  notices: { id: string; text: string; createdAt: number }[];
}
export interface ChatPage {
  exchanges: ChatExchange[];
  nextCursor: string | null;
  approvals: WebApproval[];
  available: boolean;
}
export function createWebChat(
  store: TaskStore,
  stateDir: string,
  services: Pick<
    ReturnType<typeof createAgentTaskServices>,
    "get" | "webApprovalList" | "answerWebApproval"
  >,
  available: (agentId: string) => boolean,
) {
  const history = createExecutionHistory(store, stateDir);
  return {
    available,
    list(agentId: string, before?: number): ChatPage {
      const page = store.listChatTasks(agentId, before);
      return {
        exchanges: page.ids.flatMap((id) => {
          const detail = history.detail(agentId, id);
          if (!detail) return [];
          const task = store.getTask(id);
          return [
            {
              ...detail,
              attachment:
                !!task &&
                (("telegramDocument" in task && !!task.telegramDocument) ||
                  ("discordAttachment" in task && !!task.discordAttachment)),
              notices: store.chatNotices(id),
            },
          ];
        }),
        nextCursor: page.nextCursor,
        approvals: services.webApprovalList(agentId),
        available: available(agentId),
      };
    },
    async submit(agentId: string, text: string, requestId: string) {
      return (await services.get(agentId)).submitWeb(text, requestId);
    },
    answer: services.answerWebApproval,
  };
}
