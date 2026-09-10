const startUpload = () => {
  // 使用 uploadFile（大文件自动走分块 sliceUploadFile，支持断点续传）；putObject 为单次PUT，不分块也不产生UploadId，无法续传
  cos.uploadFile(
    {
      Bucket: bucketName /* 必须  存储桶的名称 */,
      Region: 'ap-chengdu' /* 必须 存储桶所在地域 */,
      Key: formatFileDatePath(file) /* 必须 存储在桶里的对象键 */,
      Body: file /* 必须 上传文件的内容，可以为 File 对象 或者 Blob 对象 */,
      SliceSize: 1024 * 1024 * 3 /* 触发分块上传的阈值，超过3MB使用分块上传；分块数接近COS上限(10000)时SDK会自动加大分块 */,
      AsyncLimit: 3 /* 分块上传的并发量（浏览器单域名连接数有限，设过大只会白白占用内存） */,
      ProgressInterval: 1000 /* 进度回调间隔（ms），与SDK默认值一致，避免高频回调引发频繁渲染 */,
      // 关闭分块上传的 Content-MD5 计算与头下发：
      //  1) 分块 UploadPart 是非简单请求，携带 Content-MD5 会导致浏览器 CORS 预检要求桶 AllowHeader 放行 Content-MD5；
      //     线上现象是小文件（走 PutObject 不带 Content-MD5）能通，大文件（分块带 Content-MD5）所有分块 pending。
      //  2) COS 服务端对 UploadPart 的完整性通过 ETag 校验，关闭客户端 MD5 不影响数据可靠性。
      UploadCheckContentMd5: false,
      // 说明：分块 UploadPart 属于非简单请求，会触发 CORS 预检；每多一个自定义头都要求桶 CORS 的 AllowHeader 放行。
      // 因此这里只在必要时携带 Content-Type，不再带 x-cos-mime-limit（其合法取值是 MIME 通配符如 'application/*'，
      // 取值 '1' 无实际意义；生产桶已通过桶策略控制类型时更无需下发）。
      Headers: {
        'Content-Type': file.type || 'application/octet-stream'
      },
      /* 上传任务创建时，返回一个 taskId，唯一标识上传任务 */
      onTaskReady: function (taskId) {
        currentTaskId = taskId
        if (taskIds && !taskReadyNotified) {
          taskIds = taskId
          taskReadyNotified = true
          callback(taskId)
        }
      },
      /* 计算文件 MD5 值的进度 */
      onHashProgress: function (progressData) {},
      /* 上传文件的进度 */
      onProgress: function (progressData) {
        if (taskIds) {
          callback({ taskId: taskIds, name: file.name, uploadPercent: Math.round((progressData.loaded / progressData.total) * 10000) / 100 })
        } else {
          callback(Math.round((progressData.loaded / progressData.total) * 10000) / 100)
        }
      }
    },
    function (err, data) {
      if (err) {
        if (isRetryableError(err) && retried < MAX_AUTO_RETRY) {
          // 自动重试：作废模块级缓存密钥，重试时强制拉取新密钥，规避上传途中密钥失效/过期导致的4xx；
          // 续传依托SDK的UploadId缓存（同一文件同一Key只传剩余分块，跨天因Key含日期而重新上传）
          retried++
          cachedAuth = null
          setTimeout(startUpload, 5000 * retried)
        } else {
          onError(err)
        }
      } else {
        let fileUrl = 'https://' + data.Location
        if (taskIds) {
          callback({ fileUrl: fileUrl, taskId: taskIds })
        } else {
          callback(fileUrl)
        }
      }
    }
  )
}
