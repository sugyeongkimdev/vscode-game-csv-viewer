import * as vscode from 'vscode';
import { parseCsv, rowChanges, RowChanges } from './csv';

// VS Code 내장 git 확장(vscode.git)의 API 가운데 여기서 쓰는 것만 옮겨 적었다(extensions/git/src/api/git.d.ts).
interface GitRepository {
    readonly state: { readonly onDidChange: vscode.Event<void> };
    /** ref가 빈 글자면 인덱스(스테이징) 판이다(git show :경로). */
    show(ref: string, path: string): Promise<string>;
}
interface GitApi {
    getRepository(uri: vscode.Uri): GitRepository | null;
    readonly onDidOpenRepository: vscode.Event<GitRepository>;
}

const NONE: RowChanges = { add: [], mod: [], del: [] };

/**
 * 파일이 git 인덱스(스테이징) 판과 행 단위로 어떻게 다른지 지켜보고 post로 알린다. 기준은 VS Code 글자 편집기의 변경 표시와 같다.
 * 기준 판을 읽지 못하면(git 확장이 꺼짐, 저장소 밖, 추적하지 않는 파일, 충돌 중) 바뀐 행 없음으로 알린다.
 * update는 지금 표가 바뀌었을 때 부른다. 잠깐 쉬었다가 한 번만 비교한다.
 */
export function watchGit(document: vscode.TextDocument, delimiter: string, rowsNow: () => string[][], post: (c: RowChanges) => void): vscode.Disposable & { update(): void } {
    let base: string[][] | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const subs: vscode.Disposable[] = [];
    const update = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => post(base ? rowChanges(base, rowsNow()) : NONE), 200);
    };
    // 저장소 상태가 바뀔 때마다(스테이징, 커밋, 브랜치 바꾸기 등) 기준 판을 다시 읽는다.
    const load = async (repo: GitRepository): Promise<void> => {
        try {
            base = parseCsv((await repo.show('', document.uri.fsPath)).replace(/^﻿/, ''), delimiter).values;
        } catch {
            base = undefined;
        }
        if (!disposed) update();
    };
    const attach = (repo: GitRepository): void => {
        subs.push(repo.state.onDidChange(() => void load(repo)));
        void load(repo);
    };
    (async () => {
        if (document.uri.scheme !== 'file') return;
        const ext = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
        if (!ext) return;
        const api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1);
        if (disposed) return;
        const repo = api.getRepository(document.uri);
        if (repo) return attach(repo);
        // git 확장은 저장소를 늦게 찾을 수 있다. 이 파일이 든 저장소가 열리면 그때 붙는다.
        const wait = api.onDidOpenRepository(() => {
            const r = api.getRepository(document.uri);
            if (!r) return;
            wait.dispose();
            attach(r);
        });
        subs.push(wait);
    })().catch(() => undefined); // git 설정이 꺼져 있으면 getAPI가 던진다. 그때는 표시하지 않는다.
    return {
        update,
        dispose: () => {
            disposed = true;
            clearTimeout(timer);
            subs.forEach((s) => s.dispose());
        },
    };
}
