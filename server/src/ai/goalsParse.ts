import { containsPrivateData } from './privacy';
import { extractJson } from './parse';
import {
  EMPTY_GOALS,
  GOAL_TOPICS,
  goalsReply,
  type GoalDraft,
  type GoalTopic,
  type GoalsReply,
  type KnownGoalContext,
} from './goalsSchema';

const TRAINING_NUMBERS =
  /\b(\d{2,3}\s*bpm|heart\s*rate|max(?:imum)?\s*hr|\d:\d{2}\s*(?:\/|per)\s*500|pace\s*(?:of|at)\s*\d)/i;

const TOPIC_PATTERNS: { topic: GoalTopic; pattern: RegExp }[] = [
  { topic: 'targetDate', pattern: /\b(date|when|deadline|by when|race day)\b/i },
  { topic: 'daysPerWeek', pattern: /\b(days?\s*(a|per)\s*week|how often|weekly)\b/i },
  { topic: 'minutesPerSession', pattern: /\b(minutes?|how long|session length|duration)\b/i },
  { topic: 'experience', pattern: /\b(experience|beginner|intermediate|advanced|fitness level)\b/i },
  { topic: 'otherTraining', pattern: /\b(other training|cross[- ]train|gym|run|cycle|swim)\b/i },
  { topic: 'injuriesOrLimits', pattern: /\b(injur|limit|pain|health|medical)\b/i },
  { topic: 'likedWorkouts', pattern: /\b(like|enjoy|prefer)\b/i },
  { topic: 'dislikedWorkouts', pattern: /\b(dislike|hate|avoid)\b/i },
  { topic: 'sport', pattern: /\b(sport|kayak|canoe|rowing|stand[- ]?up)\b/i },
  { topic: 'goal', pattern: /\b(goal|aim|target)\b/i },
];

export function filledTopics(draft: GoalDraft, known: KnownGoalContext): Set<GoalTopic> {
  const filled = new Set<GoalTopic>();
  for (const topic of GOAL_TOPICS) {
    if (draft[topic] != null) filled.add(topic);
  }
  if (known.sport) filled.add('sport');
  if (known.experience) filled.add('experience');
  if (known.confirmed) {
    for (const topic of GOAL_TOPICS) {
      if (known.confirmed[topic] != null) filled.add(topic);
    }
  }
  return filled;
}

export function questionTopic(text: string): GoalTopic | null {
  return TOPIC_PATTERNS.find(({ pattern }) => pattern.test(text))?.topic ?? null;
}

export function mergeDraft(previous: GoalDraft, incoming: GoalDraft): GoalDraft {
  const next: GoalDraft = { ...EMPTY_GOALS, ...previous };
  for (const topic of GOAL_TOPICS) {
    const value = incoming[topic];
    if (value != null && value !== '') {
      (next as Record<string, unknown>)[topic] = value;
    }
  }
  return next;
}

export function prefillDraft(draft: GoalDraft, known: KnownGoalContext, statement: string): GoalDraft {
  const next = mergeDraft(EMPTY_GOALS, draft);
  if (!next.goal && statement.trim()) next.goal = statement.trim().slice(0, 400);
  if (!next.sport && known.sport) next.sport = known.sport;
  if (!next.experience && known.experience) next.experience = known.experience;
  if (known.confirmed) return mergeDraft(known.confirmed, next);
  return next;
}

function rejectTrainingNumbers(reply: GoalsReply): void {
  const blob = [reply.message, reply.nextQuestion?.text, ...(reply.nextQuestion?.quickAnswers ?? [])]
    .filter(Boolean)
    .join('\n');
  if (TRAINING_NUMBERS.test(blob)) {
    throw new Error('Reply set a heart rate or pace number');
  }
}

export function parseGoalsReply(
  text: string,
  previous: GoalDraft,
  known: KnownGoalContext,
  questionsAsked: number,
  maxQuestions: number
): GoalsReply {
  const parsed = goalsReply.parse(extractJson(text));
  if (containsPrivateData(parsed)) throw new Error('Reply included private data');
  rejectTrainingNumbers(parsed);

  const goals = mergeDraft(previous, parsed.goals);
  let next = parsed.nextQuestion;
  if (next) {
    const topic = questionTopic(next.text);
    // Skip a question about something already known before this reply. A field filled
    // in the same reply can still be asked, because the model may confirm it.
    if (topic && filledTopics(previous, known).has(topic)) {
      throw new Error(`Question asked about known ${topic}`);
    }
    if (questionsAsked >= maxQuestions) next = null;
  }
  if (questionsAsked >= maxQuestions) next = null;
  return { message: parsed.message, nextQuestion: next, goals };
}
