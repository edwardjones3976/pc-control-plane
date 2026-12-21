"""Read-only Windows inventory. No serial numbers, file scans or driver changes."""
from collections import Counter
import ctypes as c
import datetime as dt
import json
import re
import struct
import time
import uuid
from ctypes import byref, c_void_p as Ptr, c_uint32 as U32, c_uint64 as U64

kernel = c.windll.kernel32
kernel.CreateFileW.restype = Ptr
kernel.FindFirstVolumeW.restype = Ptr
INVALID = Ptr(-1).value
warnings = []


def query(handle, ioctl, payload=None):
    buf = c.create_string_buffer(16384)
    size = U32()
    ok = kernel.DeviceIoControl(handle, ioctl, payload, len(payload or b""),
                                buf, len(buf), byref(size), None)
    return buf.raw[:size.value] if ok else b""


def open_device(path):
    return Ptr(kernel.CreateFileW(path, 0, 3, None, 3, 0, None))


def disk(number):
    handle = open_device(r"\\.\PhysicalDrive" + str(number))
    info = {"number": number, "name": "Disk " + str(number), "size": None}
    if handle.value == INVALID:
        return info
    try:
        descriptor = query(handle, 0x2D1400, bytes(12))
        if len(descriptor) >= 32:
            offset = struct.unpack_from("<I", descriptor, 16)[0]
            if 0 < offset < len(descriptor):
                name = descriptor[offset:].split(b"\0")[0].decode("ascii", "replace").strip()
                info["name"] = name or info["name"]
            info["bus"] = {7: "USB", 11: "SATA", 17: "NVMe"}.get(descriptor[28])
        geometry = query(handle, 0x700A0)
        if len(geometry) >= 32:
            info["size"] = struct.unpack_from("<Q", geometry, 24)[0]
        return info
    finally:
        kernel.CloseHandle(handle)


def storage():
    # Enumerate DOS devices, not a fixed range of assumed physical disk numbers.
    devices = c.create_unicode_buffer(65536)
    count = kernel.QueryDosDeviceW(None, devices, len(devices))
    numbers = {int(n) for n in re.findall(r"(?i)(?:^|\0)PhysicalDrive(\d+)(?=\0)", devices[:count])}
    roots = {chr(65 + n) + ":\\" for n in range(26) if kernel.GetLogicalDrives() & (1 << n)}
    # Include mounted folders as well as drive letters. Exclude unmounted
    # recovery partitions from usable space. Their physical disks remain listed.
    name = c.create_unicode_buffer(1024)
    search = Ptr(kernel.FindFirstVolumeW(name, len(name)))
    if search.value != INVALID:
        try:
            while True:
                paths = c.create_unicode_buffer(32768)
                length = U32()
                if kernel.GetVolumePathNamesForVolumeNameW(name, paths, len(paths), byref(length)):
                    roots.update(p for p in paths[:length.value].split("\0") if p)
                if not kernel.FindNextVolumeW(search, name, len(name)):
                    break
        finally:
            kernel.FindVolumeClose(search)

    volumes = []
    for root in sorted(roots):
        kind = kernel.GetDriveTypeW(root)
        if kind not in (2, 3, 4, 6):
            continue
        item = {"root": root.rstrip("\\"), "disks": [], "size": None, "free": None,
                "type": {2: "Removable", 3: "Local", 4: "Network", 6: "RAM disk"}[kind]}
        volumes.append(item)
        if kind == 4:
            continue  # Never contact a remote share.
        total, free = U64(), U64()
        if kernel.GetDiskFreeSpaceExW(root, None, byref(total), byref(free)):
            item.update(size=total.value, free=free.value)
        path = c.create_unicode_buffer(1024)
        if not kernel.GetVolumeNameForVolumeMountPointW(root, path, len(path)):
            continue
        handle = open_device(path.value.rstrip("\\"))
        if handle.value == INVALID:
            continue
        try:
            extents = query(handle, 0x560000)
            if len(extents) >= 8:
                n = min(struct.unpack_from("<I", extents)[0], (len(extents)-8)//24)
                item["disks"] = sorted({struct.unpack_from("<I", extents, 8+24*i)[0] for i in range(n)})
                numbers.update(item["disks"])
        finally:
            kernel.CloseHandle(handle)
    if not count:
        warnings.append("Disk enumeration incomplete")
    return [disk(n) for n in sorted(numbers)], volumes


class Adapter(c.Structure):
    _fields_ = [("name", c.c_wchar * 128), ("vendor", U32), ("device", U32),
                ("subsystem", U32), ("revision", U32), ("vram", c.c_size_t),
                ("system", c.c_size_t), ("shared", c.c_size_t),
                ("low", U32), ("high", U32), ("flags", U32)]


def com(obj, slot, *types):
    table = c.cast(obj, c.POINTER(c.POINTER(Ptr))).contents
    return c.WINFUNCTYPE(c.c_long, Ptr, *types)(table[slot])


def adapters():
    factory = Ptr()
    iid = uuid.UUID("770aae78-f26f-4dba-a829-253c83d1b387").bytes_le
    if c.windll.dxgi.CreateDXGIFactory1(iid, byref(factory)):
        raise OSError("DXGI")
    result = {}
    try:
        for n in range(64):
            obj, desc = Ptr(), Adapter()
            if com(factory, 12, U32, Ptr)(factory, n, byref(obj)):
                break
            try:
                if com(obj, 10, Ptr)(obj, byref(desc)) or desc.flags & 2:
                    continue
                # Exclude software/virtual monitor drivers without local VRAM.
                if not desc.vram and desc.vendor not in (0x1002, 0x10de, 0x8086):
                    continue
                luid = f"luid_0x{desc.high:08x}_0x{desc.low:08x}"
                result[luid] = {"name": desc.name.strip(), "vram": desc.vram,
                                "vendor": hex(desc.vendor), "pci": f"{desc.vendor:04X}:{desc.device:04X}", "used": None, "load": None}
            finally:
                com(obj, 2)(obj)
    finally:
        com(factory, 2)(factory)
    return result


class CounterItem(c.Structure):
    _fields_ = [("name", c.c_wchar_p), ("status", U32), ("value", c.c_double)]


def samples(pdh, counter):
    size, count = U32(), U32()
    read = pdh.PdhGetFormattedCounterArrayW
    read(counter, 0x200, byref(size), byref(count), None)
    if not 0 < size.value <= 16777216:
        return
    buf = c.create_string_buffer(size.value)
    if read(counter, 0x200, byref(size), byref(count), buf):
        return
    items = c.cast(buf, c.POINTER(CounterItem))
    for i in range(count.value):
        item = items[i]
        if item.status in (0, 1) and item.value >= 0 and item.name:
            yield item.name.lower(), item.value


def gpu_metrics(gpus):
    pdh = c.windll.pdh
    q = Ptr()
    if pdh.PdhOpenQueryW(None, 0, byref(q)):
        raise OSError("PDH")
    try:
        memory, engine = Ptr(), Ptr()
        mem_ok = not pdh.PdhAddEnglishCounterW(q, r"\GPU Adapter Memory(*)\Dedicated Usage", 0, byref(memory))
        eng_ok = not pdh.PdhAddEnglishCounterW(q, r"\GPU Engine(*)\Utilization Percentage", 0, byref(engine))
        pdh.PdhCollectQueryData(q)
        time.sleep(0.35)
        pdh.PdhCollectQueryData(q)
        if mem_ok:
            for key, value in samples(pdh, memory):
                luid = key.split("_phys_")[0]
                if luid in gpus:
                    gpus[luid]["used"] = round(value)
        if eng_ok:
            loads = {}
            for key, value in samples(pdh, engine):
                match = re.search(r"(luid_0x[\da-f]+_0x[\da-f]+)(_phys_\d+_eng_\d+)_", key)
                if match and match[1] in gpus:
                    k = match.groups()
                    loads[k] = loads.get(k, 0) + value
            for (luid, _), value in loads.items():
                gpus[luid]["load"] = max(gpus[luid]["load"] or 0, round(min(value, 100), 1))
    finally:
        pdh.PdhCloseQuery(q)


def physical_adapters(devices):
    # A virtual monitor can expose another DXGI adapter backed by the same PCI
    # device. Bound each PCI model by its present device count, not its name.
    cm = c.windll.cfgmgr32
    guid = "{4d36e968-e325-11ce-bfc1-08002be10318}"
    size = U32()
    flags = 0x300  # filter by class and present devices
    if cm.CM_Get_Device_ID_List_SizeW(byref(size), guid, flags) or not size.value:
        raise OSError("Display inventory unavailable")
    names = c.create_unicode_buffer(size.value)
    if cm.CM_Get_Device_ID_ListW(guid, names, size, flags):
        raise OSError("Display inventory changed")
    counts = Counter(f"{v}:{d}" for v, d in re.findall(
        r"PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})", names[:].upper()))
    cards = []
    for gpu in sorted(devices.values(), key=lambda g: (g["used"] is None, g["load"] is None)):
        key = gpu["pci"]
        if counts[key] > 0:
            cards.append(gpu)
            counts[key] -= 1
    if any(counts.values()):
        warnings.append("Some PCI devices lack DXGI readings")
    return cards


if __name__ == "__main__":
    kernel.SetErrorMode(1)  # no removable-media popups in this process
    devices, disks, volumes = {}, [], []
    try:
        disks, volumes = storage()
    except (OSError, ValueError, AttributeError):
        warnings.append("Storage unavailable")
    try:
        devices = adapters()
        gpu_metrics(devices)
    except (OSError, ValueError, AttributeError):
        warnings.append("GPU readings incomplete")
    try:
        cards = physical_adapters(devices)
    except (OSError, AttributeError):
        cards = []
        warnings.append("Physical GPU count unavailable")
    print(json.dumps(dict(capturedAt=dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                          gpus=cards, disks=disks, volumes=volumes, warnings=warnings),
                     allow_nan=False))
