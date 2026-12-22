/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Рабочий не переживает хозяина.
//!
//! ⚠⚠ `WorkerHandle::drop` написан правильно и **не вызывается никогда**: `tao`
//! завершает цикл событий через `process::exit`, а тот деструкторы не исполняет.
//! Значит при ОБЫЧНОМ закрытии окна рабочий оставался жив, а идущий проход
//! доживал сиротой, держа замок индекса glossa. Следующий запуск ждал этот замок
//! пятнадцать секунд, получал «занято», и единственный стартовый проход
//! заканчивался ошибкой — после чего поиск отвечал «индекс ещё собирается» до
//! перезапуска, и повторять было некому. Все три несогласных сигнала, которые
//! видел заказчик 23.12.2026, выводятся отсюда.
//!
//! Лечится не деструктором, а операционной системой: дочерний процесс кладётся в
//! Job object с `KILL_ON_JOB_CLOSE`. Дескриптор задания закрывается вместе с
//! процессом — как бы тот ни умер, включая `process::exit` и падение, — и ядро
//! уносит рабочего за ним.
//!
//! ⚠ Убийство посреди записи индекса допустимо ровно постольку, поскольку оно и
//! так уже было концом: `Drop` убивал рабочего по истечении отсрочки. Эта правка
//! не вводит новый способ умереть, она делает надёжным тот, что был задуман.
//!
//! На прочих платформах — пусто: там это не нужно, потому что `tao` не единственный
//! путь выхода и деструкторы выполняются.

#[cfg(target_os = "windows")]
mod windows_job {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// Дескриптор задания, живущий столько же, сколько процесс.
    ///
    /// ⚠ Намеренно НИКОГДА не закрывается руками: закрытие — это и есть сигнал
    /// «хозяин кончился», и устроить его должна ОС при завершении процесса, а не
    /// мы в середине работы.
    struct Job(HANDLE);

    // HANDLE это сырой указатель; задание неизменяемо после создания и годится
    // для `AssignProcessToJobObject` из любого потока.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    static JOB: OnceLock<Option<Job>> = OnceLock::new();

    fn job() -> Option<HANDLE> {
        JOB.get_or_init(|| {
            // SAFETY: без имени и без атрибутов безопасности — обычное безымянное задание.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                tracing::warn!(
                    target: "volt_file_search",
                    error = %std::io::Error::last_os_error(),
                    "job object not created: an abandoned worker may outlive this process"
                );
                return None;
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `limits` принадлежит нам и описан размером того же типа.
            let set = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    std::ptr::addr_of!(limits).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if set == 0 {
                tracing::warn!(
                    target: "volt_file_search",
                    error = %std::io::Error::last_os_error(),
                    "job object has no kill-on-close: an abandoned worker may outlive this process"
                );
                return None;
            }
            Some(Job(handle))
        })
        .as_ref()
        .map(|job| job.0)
    }

    /// Положить рабочего в задание. Неудача — не повод не запускать его.
    ///
    /// ⚠ Отказ записывается, а не глотается: без задания мы возвращаемся ровно к
    /// тому поведению, которое чиним, и знать об этом надо.
    pub fn adopt(child: &std::process::Child) {
        let Some(job) = job() else {
            return;
        };
        use std::os::windows::io::AsRawHandle;
        // SAFETY: дескриптор принадлежит живому `Child`, которого мы держим.
        let assigned = unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) };
        if assigned == 0 {
            tracing::warn!(
                target: "volt_file_search",
                pid = child.id(),
                error = %std::io::Error::last_os_error(),
                "worker not adopted by the job object: it may outlive this process"
            );
        }
    }
}

#[cfg(target_os = "windows")]
pub use windows_job::adopt;

/// На не-Windows задание не нужно: там выход идёт обычным путём.
#[cfg(not(target_os = "windows"))]
pub fn adopt(_child: &std::process::Child) {}
