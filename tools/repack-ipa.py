# Repacks an IPA as a ZIP with every entry stored (no deflate). This is a manual fallback only: the shell
# (silike.js repairIpa) now rewrites the zero-length DEFLATE entries that silike's runtime rejects
# ("damaged deflate data (error 8)", so far: the Kugou concept edition 2.4.5 IPA) automatically on install.
# The archive contents are copied byte for byte.
#
#   py tools/repack-ipa.py <input.ipa> <output.ipa>
import sys
import zipfile


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__ or 'usage: python tools/repack-ipa.py <input.ipa> <output.ipa>')
        return 2
    source, target = sys.argv[1], sys.argv[2]
    with zipfile.ZipFile(source) as source_zip, zipfile.ZipFile(target, 'w', zipfile.ZIP_STORED) as target_zip:
        for item in source_zip.infolist():
            data = source_zip.read(item)
            packed = zipfile.ZipInfo(item.filename, item.date_time)
            packed.external_attr = item.external_attr
            packed.create_system = item.create_system
            packed.compress_type = zipfile.ZIP_STORED
            target_zip.writestr(packed, data)
    print(f'repacked {source} -> {target}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())