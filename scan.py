"""Scan for the Enya NOVA Go Sonic, list its GATT table and send read-only queries."""
import asyncio
import sys

from bleak import BleakClient, BleakScanner

WRITE_UUID = "0000ab12-0000-1000-8000-00805f9b34fb"
NOTIFY_UUID = "0000ab13-0000-1000-8000-00805f9b34fb"


def frame(hi: int, lo: int, data: bytes = b"") -> bytes:
    body = bytes([len(data) + 5, hi, lo]) + data
    chk = 0xFF - (sum(body) % 256)
    return b"\xAA\x55" + body + bytes([chk]) + b"\x55\xAA"


# Read-only queries (HIGH = 0x10)
QUERIES = {
    "device_info": 0x10,
    "charge": 0x11,
    "amp": 0x06,
    "eq": 0x07,
    "mod": 0x08,
    "noise_gate": 0x09,
    "delay": 0x0A,
    "reverb": 0x0B,
    "timbre": 0x0C,
    "mix_guitar": 0x00,
    "mix_otg": 0x01,
    "mix_bt": 0x02,
    "mix_box": 0x03,
    "mix_ear": 0x04,
    "mix_line": 0x05,
    "auto_shutdown": 0x0E,
}


async def main() -> None:
    print("Scanning 10 s ...")
    found = await BleakScanner.discover(timeout=10.0, return_adv=True)
    target = None
    for dev, adv in found.values():
        name = adv.local_name or dev.name or ""
        if name:
            print(f"  {dev.address}  rssi={adv.rssi:4}  {name}  uuids={adv.service_uuids}")
        if "sonic" in name.lower() or "nova" in name.lower():
            target = dev
    if target is None:
        print("Guitar not found.")
        sys.exit(1)

    print(f"\nConnecting to {target.name} ({target.address}) ...")
    async with BleakClient(target) as client:
        for svc in client.services:
            print(f"service {svc.uuid}")
            for ch in svc.characteristics:
                print(f"   char {ch.uuid}  {ch.properties}")

        def on_notify(_, data: bytearray) -> None:
            print(f"   <- {data.hex(' ').upper()}")

        await client.start_notify(NOTIFY_UUID, on_notify)
        for name, lo in QUERIES.items():
            pkt = frame(0x10, lo)
            print(f"\n{name}: -> {pkt.hex(' ').upper()}")
            await client.write_gatt_char(WRITE_UUID, pkt, response=False)
            await asyncio.sleep(0.6)
        await asyncio.sleep(1.0)
        await client.stop_notify(NOTIFY_UUID)


asyncio.run(main())
