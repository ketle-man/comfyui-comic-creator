"""PSD files: say what the extra channel of the merged picture is.

psd-tools writes the merged picture of a page as RGBA but not the mark that makes the 4th channel its
transparency. Photoshop then lists it as "Alpha 1", and CLIP STUDIO PAINT as a selection layer on top.
"""
import struct


def mark_merged_alpha(data: bytes) -> bytes:
    """PSD bytes with a negative layer count, the mark of the PSD format for "the first extra channel is
    the transparency of the merged picture". Files without layers or without that channel stay as they are."""
    if data[:6] != b"8BPS\x00\x01" or struct.unpack_from(">HIIHH", data, 12)[::4] != (4, 3):    # RGB, 4 channels
        return data
    pos = 26                                                # the header
    for _ in range(2):                                      # color mode data, image resources
        pos += 4 + struct.unpack_from(">I", data, pos)[0]
    section, info = struct.unpack_from(">II", data, pos)    # layer and mask section, layer info
    if section < 6 or info < 2:
        return data
    pos += 8
    count = struct.unpack_from(">h", data, pos)[0]
    if count <= 0:
        return data
    return b"".join((data[:pos], struct.pack(">h", -count), memoryview(data)[pos + 2:]))
