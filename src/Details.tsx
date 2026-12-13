import { detailRoutes } from './details/LazyDetails'
import conversations from './details/ConversationPanels'
import agents from './details/AgentPanels'
import tasks from './details/TaskPanels'
import messages from './details/MessagePanels'

// Standalone callers mount synchronously and can measure the panel on commit.
export const Details = detailRoutes({ conversations, agents, tasks, messages })
