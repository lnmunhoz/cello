// Display's switches for what a card or a list row shows, each kept on this device and on until turned off:
// its milestone chip (CEL-113, cards only), its labels, its parent task, and who made it.
import { displaySwitch } from "../lib/displaySwitch.ts"

const chip = displaySwitch("cello:card-milestone", true)
const labels = displaySwitch("cello:card-labels", true)
const parent = displaySwitch("cello:card-parent", true)
const creator = displaySwitch("cello:card-creator", true)

export const showCardMilestone = chip.set
export const useCardMilestone = chip.use
export const showCardLabels = labels.set
export const useCardLabels = labels.use
export const showCardParent = parent.set
export const useCardParent = parent.use
export const showCardCreator = creator.set
export const useCardCreator = creator.use
