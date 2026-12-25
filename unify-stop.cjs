if (process.send) {
  const stop = () => process.emit('SIGINT')
  process.once('disconnect',stop)
  process.on('message',message=>{
    if(message==='shutdown'){
      process.removeListener('disconnect',stop)
      process.disconnect()
      stop()
    }
  })
}
