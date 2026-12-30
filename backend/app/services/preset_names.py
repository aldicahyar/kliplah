"""Names of what the user keeps in a collection: tidied, limited, and unique without regard to case."""
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session

from app.core.errors import AppError
from app.services._common import err

NAME_MAX_CHARS = 40


def clean_name(name: str, noun: str) -> str:
    """``noun`` says what is being named, in lower case."""
    cleaned = " ".join(name.split()) if isinstance(name, str) else ""
    if not cleaned:
        raise err("VALIDATION", f"Nama {noun} tidak boleh kosong.")
    if len(cleaned) > NAME_MAX_CHARS:
        raise err("VALIDATION", f"Nama {noun} paling banyak {NAME_MAX_CHARS} karakter.")
    return cleaned


def name_clash(name: str, noun: str) -> AppError:
    return err("INVALID_STATE", f"{noun.capitalize()} bernama '{name}' sudah ada.")


def flush_unique(session: Session, name: str, noun: str) -> None:
    """Somebody else may have taken the name since it was checked."""
    try:
        session.flush()
    except IntegrityError as exc:
        raise name_clash(name, noun) from exc
