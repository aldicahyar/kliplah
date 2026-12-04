"""Cooperative cancellation exception for worker jobs."""
from yt_dlp.utils import DownloadCancelled


class JobCancelled(DownloadCancelled):
    """Raised when the user requests job cancellation; passes through yt-dlp unwrapped."""

    def __init__(self, message: str = "Dibatalkan pengguna") -> None:
        super().__init__(message)
