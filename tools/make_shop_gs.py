"""把店家的 menu.json（{"shop": 店名, "menu": [...]}）套進 gas/Code.gs，產生該店專用的 Code.gs。
用法：python tools/make_shop_gs.py 店家.json 輸出.gs"""
import json, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / 'gas' / 'Code.gs').read_text(encoding='utf-8')
m = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
out = src.replace("var SHOP_NAME = '範例小吃店';", 'var SHOP_NAME = %s;' % json.dumps(m['shop'], ensure_ascii=False))
a = out.index('var DEFAULT_MENU = ['); b = out.index('];', a) + 2
out = out[:a] + 'var DEFAULT_MENU = ' + json.dumps(m['menu'], ensure_ascii=False, indent=1) + ';' + out[b:]
assert out != src
pathlib.Path(sys.argv[2]).write_text(out, encoding='utf-8', newline='\n')
print('已產生', sys.argv[2])
