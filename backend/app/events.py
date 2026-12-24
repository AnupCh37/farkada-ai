import asyncio
from dataclasses import dataclass
import threading
from typing import Iterable


@dataclass(eq=False)
class EventSubscription:
    user_id: int
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue[None]


class EventHub:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: dict[int, list[EventSubscription]] = {}

    def subscribe(self, user_id: int) -> EventSubscription:
        subscription = EventSubscription(
            user_id=user_id,
            loop=asyncio.get_running_loop(),
            queue=asyncio.Queue(maxsize=1),
        )
        with self._lock:
            self._subscribers.setdefault(user_id, []).append(subscription)
        return subscription

    def unsubscribe(self, subscription: EventSubscription) -> None:
        with self._lock:
            subscriptions = self._subscribers.get(subscription.user_id, [])
            if subscription in subscriptions:
                subscriptions.remove(subscription)
            if not subscriptions:
                self._subscribers.pop(subscription.user_id, None)

    def publish(self, user_ids: Iterable[int]) -> None:
        with self._lock:
            subscribers = [
                subscription
                for user_id in set(user_ids)
                for subscription in self._subscribers.get(user_id, [])
            ]
        for subscription in subscribers:
            try:
                subscription.loop.call_soon_threadsafe(
                    self._signal, subscription.queue
                )
            except RuntimeError:
                self.unsubscribe(subscription)

    @staticmethod
    def _signal(queue: asyncio.Queue[None]) -> None:
        if queue.full():
            # One queued invalidation is enough to trigger a fresh database read.
            return
        queue.put_nowait(None)


event_hub = EventHub()
