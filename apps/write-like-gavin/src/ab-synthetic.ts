// Entirely invented: no line here comes from Gavin or anyone else. The
// synthetic A/B run reads nothing outside this file, so it cannot touch the
// held private corpus.
export const SYNTHETIC_EXEMPLARS = {
  blog: [
    "I rebuilt the shed door on Saturday. The hinge was never the problem. The frame was, and I had been oiling the wrong thing for a year.",
    "A month into keeping a paper calendar, the interesting part isn't what I added. It's what I stopped pretending would fit.",
    "The garden did fine while I was away. Turns out the tomatoes needed less supervision and more room. I probably did, too.",
    "I thought the best part of the workshop would be the new tooling. It was the checklist I wrote afterward.",
    "Small confession: I label cables now. It took one very long evening behind the desk to convert me.",
  ],
  email: [
    "Hi Sam,\n\nQuick follow-up on the invoice. Could you send the updated copy by Thursday? No rush if it needs another day.\n\nThanks,\nRiley",
    "Hi both,\n\nThanks for reviewing the proposal. I folded your comments into section two. One last look?\n\nRiley",
    "Morning,\n\nWhat I took from the call: the date holds, and I owe you a smaller budget by Friday.\n\nRiley",
    "Hi Jo,\n\nThe room is booked for the 14th. I'll bring the adapters, you bring the good coffee.\n\nRiley",
    "Hello,\n\nThe parcel shows as delivered but it isn't at the front desk. Could you check the back office?\n\nMany thanks,\nRiley",
  ],
  text: [
    "yep, outside by the side door. text when you're ready",
    "dinner still good? getting there around seven, give or take",
    "running late, train stalled. start without me",
    "ha, fair. tomorrow then",
    "found your charger. it was in the fruit bowl, naturally",
  ],
} as const;

export type SyntheticChannel = keyof typeof SYNTHETIC_EXEMPLARS;

export interface SyntheticCase {
  id: string;
  request: { audience: string; channel: SyntheticChannel } & (
    | { draft: string }
    | { topic: string }
  );
}

export const SYNTHETIC_CASES: readonly SyntheticCase[] = [
  {
    id: "syn-01",
    request: {
      audience: "Alex",
      channel: "text",
      topic: "running fifteen minutes late",
    },
  },
  {
    id: "syn-02",
    request: {
      audience: "Morgan",
      channel: "text",
      topic: "moving climbing to Sunday",
    },
  },
  {
    id: "syn-03",
    request: {
      audience: "Priya",
      channel: "text",
      topic: "whether the spare key turned up",
    },
  },
  {
    id: "syn-04",
    request: {
      audience: "Dee",
      channel: "text",
      draft: "I will pick up the bread, do you need anything else?",
    },
  },
  {
    id: "syn-05",
    request: {
      audience: "the landlord",
      channel: "email",
      topic: "a dripping kitchen tap",
    },
  },
  {
    id: "syn-06",
    request: {
      audience: "the team",
      channel: "email",
      topic: "moving the planning call to Thursday",
    },
  },
  {
    id: "syn-07",
    request: {
      audience: "Jordan",
      channel: "email",
      topic: "thanks for reviewing the budget draft",
    },
  },
  {
    id: "syn-08",
    request: {
      audience: "the venue manager",
      channel: "email",
      draft:
        "We would like to confirm the booking and ask whether there is parking.",
    },
  },
  {
    id: "syn-09",
    request: {
      audience: "readers",
      channel: "blog",
      topic: "what a week without notifications changed",
    },
  },
  {
    id: "syn-10",
    request: {
      audience: "readers",
      channel: "blog",
      topic: "fixing a wobbly desk properly",
    },
  },
];
