; Fork (Volt) — снятие рабочего процесса поиска по файлам.
;
; ⚠⚠ Рабочий проход индексации — ЭТО ТОТ ЖЕ Volt.exe, запущенный заново с флагом
; --file-search-worker (worker_host.rs:45-48) и без окна (CREATE_NO_WINDOW, там же :58).
; А шаблон ищет запущенное приложение ПО ПУТИ к exe (CheckIfAppIsRunning,
; installer.nsi:680 при установке и :817 при удалении) — а путь у рабочего ровно этот.
; Значит пока Volt открыт, в системе ДВА процесса по одному пути, и один из них
; закрыть как окно нельзя. Отсюда «Не удалось закрыть Volt» у заказчика 23.12.2026:
; до появления рабочего 21.12 Volt.exe был один, и установщик справлялся.
;
; Снимаем ТОЛЬКО рабочего — по флагу в командной строке, а не по имени образа.
; Главное окно остаётся шаблону: спросить человека и закрыть — его работа, и мы её
; не отнимаем. После снятия рабочего проверка видит ровно то, что видела до 21.12.
;
; ⚠ Перезапуска не будет: хозяин поднимает рабочего только по запросу на проход
; (WorkerPassSource::ask, worker_host.rs:177-191), а не сам по себе.
;
; ⚠ Неудача здесь не стоит установки: код возврата снимается и выбрасывается.
; Нет рабочего — команда ничего не делает, и это норма.
;
; Имя «Вольт» для ярлыков по-прежнему живёт в своём шаблоне installer.nsi: ярлык
; на рабочем столе создаётся на финишной странице, уже после NSIS_HOOK_POSTINSTALL.

; ⚠⚠ Фильтр обязан держаться ИМЕНИ ОБРАЗА, а не одного флага. Замерено: один
; флаг ловит ЛЮБОЙ процесс, у которого этот текст оказался в командной строке, —
; проверка на этой машине вернула bash.exe и powershell.exe. Установщик УБИВАЕТ
; найденное, то есть без имени образа он зарубил бы человеку терминал.
;
!macro VoltKillFileSearchWorker
  Push $0
  nsExec::Exec "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command $\"Get-CimInstance Win32_Process -Filter 'Name = ''Volt.exe'' AND CommandLine LIKE ''%--file-search-worker%''' | Invoke-CimMethod -MethodName Terminate$\""
  Pop $0
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro VoltKillFileSearchWorker
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro VoltKillFileSearchWorker
!macroend
