import re,sys
src=open(sys.argv[1]).read()
for m in re.finditer(r'function (render\w+Card)\((\w)\b', src):
    name,var=m.group(1),m.group(2)
    start=m.start(); end=src.find('\nfunction ',start+10); body=src[start:end]
    sm=re.search(r'const shown = \[(.*?)\];',body,re.S)
    if not sm: continue
    shown=set(re.findall(r"'([^']+)'",sm.group(1)))
    rest=body[sm.end():]
    used=set(re.findall(r'\b%s\.([a-zA-Z_][\w]*)'%var,rest))|set(re.findall(r"\b%s\['([^']+)'\]"%var,rest))
    used-= {'length','map','join','filter'}
    print(name, 'line', src[:start].count('\n')+1+2441)
    print('  read on card but not in shown (rendered twice):', sorted(used-shown))
    print('  in shown but never read (hidden from catch-all):', sorted(shown-used))
