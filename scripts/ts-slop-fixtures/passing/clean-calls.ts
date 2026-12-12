// The clean counterpart to no-fetch, no-set-timeout, no-date-now and
// no-math-random: the services own the clock, the random and the wire.
import { Clock, Duration, Effect, HttpClient, Random } from "effect";

export const wait = Effect.sleep(Duration.seconds(1));
export const time = Clock.currentTimeMillis;
export const pick = Random.nextIntBetween(1, 6);
export const get = (url: string) => HttpClient.get(url);
