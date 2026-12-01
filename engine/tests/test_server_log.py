"""The engine log keeps real failures and leaves out a client that hung up first."""

from __future__ import annotations

import logging

from openstems.api.server import _ClosedPipeFilter


def _record(message: str, exc: BaseException | None) -> logging.LogRecord:
    info = (type(exc), exc, None) if exc else None
    return logging.LogRecord("asyncio", logging.ERROR, __file__, 1, message, (), info)


def test_a_client_that_hung_up_is_left_out() -> None:
    record = _record(
        "Exception in callback _ProactorBasePipeTransport._call_connection_lost(None)",
        ConnectionResetError(10054, "An existing connection was forcibly closed"),
    )
    assert not _ClosedPipeFilter().filter(record)


def test_other_errors_are_kept() -> None:
    keep = _ClosedPipeFilter()
    # The same error raised elsewhere.
    assert keep.filter(_record("Exception in callback Server._accept", ConnectionResetError()))
    # Another error from the same callback.
    assert keep.filter(
        _record("Exception in callback x._call_connection_lost(None)", OSError("disk full"))
    )
    # No exception at all.
    assert keep.filter(_record("Task was destroyed but it is pending!", None))


def test_the_filter_sits_on_the_asyncio_logger() -> None:
    from openstems.api import server

    logger = logging.getLogger("asyncio")
    before = list(logger.filters)
    root = logging.getLogger()
    handlers = list(root.handlers)
    try:
        server._setup_logging()
        assert any(isinstance(f, _ClosedPipeFilter) for f in logger.filters)
    finally:
        logger.filters[:] = before
        for handler in root.handlers[:]:
            if handler not in handlers:
                root.removeHandler(handler)
                handler.close()
