import pathlib

p = pathlib.Path('crates/mtx-platform/src/encoding.rs')
s = p.read_text()

old16 = """    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();"""
new16 = """    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes(*pair)
            } else {
                u16::from_be_bytes(*pair)
            }
        })
        .collect();"""
assert old16 in s
s = s.replace(old16, new16, 1)

old32 = """    for chunk in bytes.chunks_exact(4) {
        let value = if little_endian {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        };"""
new32 = """    for chunk in bytes.as_chunks::<4>().0 {
        let value = if little_endian {
            u32::from_le_bytes(*chunk)
        } else {
            u32::from_be_bytes(*chunk)
        };"""
assert old32 in s
s = s.replace(old32, new32, 1)

p.write_text(s)
print('ok')
