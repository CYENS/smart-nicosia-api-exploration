import { Building2, Clock3, Footprints, Radio, type LucideIcon } from "lucide-react"

// Questions that show the city off, grouped by what the answer brings back.
export type QuestionGroup = { title: string; icon: LucideIcon; questions: string[] }

export const QUESTION_GROUPS: QuestionGroup[] = [
  {
    title: "Live now",
    icon: Radio,
    questions: [
      "How busy is Nicosia today?",
      "Where can I park near Ledras Street?",
      "Which bins are full?",
      "How are air quality and noise right now?",
      "Is it a good afternoon for a walk?",
      "Which pharmacies are on duty tonight near Eleftheria Square?",
      "What events and places are open tonight in Nicosia?",
    ],
  },
  {
    title: "Through the day",
    icon: Clock3,
    questions: [
      "Compare Ledras and CYENS today",
      "How did the street lights behave last night?",
      "Where did people walk the most yesterday?",
      "How did parking change since yesterday?",
    ],
  },
  {
    title: "The 3D city",
    icon: Building2,
    questions: [
      "Show the dangerous buildings in the old town",
      "Which areas have the most dangerous buildings?",
      "How tall are the buildings around Eleftheria Square?",
      "Are there dangerous high-rise buildings in Strovolos?",
    ],
  },
  {
    title: "On foot",
    icon: Footprints,
    questions: [
      "Where am I, and are there dangerous buildings near me?",
      "Walk me to the Cyprus Museum, avoiding the dangerous buildings",
      "Plan a 3-hour walking tour of museums in the old town, starting at Eleftheria Square",
      "What can I reach on foot in 10 and 20 minutes from Eleftheria Square?",
    ],
  },
]

// One question per group opens the empty conversation: simple everyday prompts with rich visual output.
const STARTER_PICKS = [0, 0, 0, 3]
export const STARTERS = QUESTION_GROUPS.map((g, i) => ({ icon: g.icon, group: g.title, question: g.questions[STARTER_PICKS[i]] }))
