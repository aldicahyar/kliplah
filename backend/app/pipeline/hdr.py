"""Bring HDR video (HLG and PQ, as phones record it) down to what an ordinary screen shows."""

HDR_TRANSFERS = ("arib-std-b67", "smpte2084")  # HLG and PQ, in the words of ffprobe
_WHITE_NITS = 203  # where ordinary white sits in HDR video (ITU-R BT.2408)


def hdr_transfer_of(stream: dict) -> str | None:
    """The HDR curve ffprobe names for a video stream; ``None`` for ordinary video."""
    transfer = stream.get("color_transfer")
    return transfer if transfer in HDR_TRANSFERS else None


def hdr_to_sdr(transfer: str) -> str:
    """Filters from HDR to bt709 in limited range; the numbers of HDR taken as they are look pale.

    All tags are set first: zscale refuses a video that names its curve but not its other colors.
    """
    return (f"setparams=color_primaries=bt2020:color_trc={transfer}:colorspace=bt2020nc:range=tv,"
            f"zscale=t=linear:npl={_WHITE_NITS},format=gbrpf32le,"
            "zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv")
